// decisão: ADR-0025 (MCP como plano de controle assíncrono fora do jail)
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
// SPEC-0013 Q56: controle assíncrono do hx pelo MCP. O servidor MCP é um plano de controle fino:
// nunca roda trabalho de modelo no próprio processo. `start` lança `hx run --run-id <id>` como
// processo DESTACADO (`detached`: sessão própria no POSIX, sem console no Windows; stdio em arquivo) — o run sobrevive ao servidor e à
// sessão que o chamou; o resto (status, relatório, espera, interrupção, lista) lê o disco do run,
// então outra instância do servidor enxerga o mesmo estado. Cada run aplica o próprio jail,
// recursos e permissões pelo config do projeto (Q31/Q48/Q55).
import { globalConfigDir } from "../config/index.ts";
import { mergeProcessInfo, readProcessInfo, requestInterrupt } from "../kernel/pause.ts";
import { type CcSessionBlock, readCcSessionBlock } from "../observability/cc-session.ts";
import { forgetProject } from "../observability/project-admin.ts";
import {
  type AdminDeps,
  continueRun,
  deleteRun,
  ownsRun,
  pauseRun,
  runLiveness,
} from "../observability/run-admin.ts";
import {
  type InspectOptions,
  type RunInspection,
  inspectRun,
} from "../observability/run-inspect.ts";
import { resolveRunName } from "../observability/run-name.ts";
import { assertRunId } from "../workflows/runner.ts";

/** O que `start` precisa para montar o comando do run. */
export interface LaunchSpec {
  runId: string;
  task: string;
  projectDir: string;
  mode: "agentic" | "workflow";
  workflow?: string;
  permissionMode?: string;
  /** SPEC-0015 I2: caminhos absolutos das imagens, repassados como `--image`. */
  images?: string[];
}

export interface StartArgs {
  project_dir: string;
  task?: string;
  task_file?: string;
  mode?: "agentic" | "workflow";
  workflow?: string;
  permission_mode?: string;
  /** SPEC-0015 I2: imagens (relativas a project_dir) anexadas à tarefa. */
  images?: string[];
}

export type StartResult =
  | { ok: true; runId: string; runDir: string; pid: number; projectDir: string }
  | { ok: false; error: string; log?: string };

export interface RunRef {
  run_id: string;
  project_dir: string;
}

/** Evento em forma curta: nunca leva `input`/`output` (payloads do modelo). */
export interface ShortEvent {
  seq: number;
  ts: number;
  kind: string;
  agent?: string;
  detail: string;
}

export interface RunStatus {
  runId: string;
  runDir: string;
  /** `paused`: vivo e congelado por `hx pause` / `hx_pause`. */
  state: "running" | "paused" | "finished" | "stopped" | "not_found";
  /** Pausa cooperativa pedida e ainda não reconhecida pelo run ("pausing…"); `state` segue `running`. */
  pausing: boolean;
  outcome: string | null;
  failureClass: string | null;
  /** Nome curto do run (src/observability/run-name.ts); derivado da tarefa em run antigo. */
  name: string;
  task: string;
  startedAt: string | null;
  elapsedS: number;
  lastEventAgeS: number | null;
  usd: number;
  tokens: number;
  llmCalls: number;
  pid: number | null;
  alive: boolean;
  paused: boolean;
  lastEvents: ShortEvent[];
  /** ADR-0040: sessão do Claude Code que começou o run (custo dela antes e depois). */
  ccSession?: CcSessionBlock;
}

interface ProcessInfo {
  pid: number;
  startedAt: string;
  mode: string;
}

const HX_ROOT = resolve(import.meta.dir, "..", "..");
const LOG_FILE = "process.log";
const STARTUP_WAIT_MS = 3000;
const LAST_EVENTS = 12;
const MAX_WAIT_S = 300;
const WAIT_POLL_MS = 500;
// A mensagem final do gerente traz a tabela de critérios; o resto do relatório está no report.json.
const FINAL_MESSAGE_MAX = 8000;
const DEFAULT_RUNS_LIMIT = 20;

function newRunId(): string {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15);
  return `${stamp}-${crypto.randomUUID().replace(/-/g, "").slice(0, 6)}`;
}

/** De onde o servidor MCP roda: o binário atual e, se for do fonte, o `.ts` de entrada. */
export interface LaunchHost {
  execPath: string;
  argv1: string | undefined;
  hxRoot: string;
  exists: (path: string) => boolean;
}

function currentHost(): LaunchHost {
  return {
    execPath: process.execPath,
    argv1: process.argv[1],
    hxRoot: HX_ROOT,
    exists: existsSync,
  };
}

/**
 * Comando real: o mesmo `hx run` do shell. SPEC-0014 P3 / ADR-0027: relança `process.execPath` —
 * no binário compilado (Linux ou `hx-windows-x64.exe`) ele já é o hx e `src/cli.ts` não existe;
 * do fonte (`bun src/cli.ts mcp`, `argv[1]` termina em `.ts`) soma o `.ts` de entrada e o `.env`
 * do hx, lido pelo bun (nunca por nós). Sem `setsid`: o destacamento é o `detached` do spawn.
 */
export function defaultCommand(s: LaunchSpec, host: LaunchHost = currentHost()): string[] {
  const fromSource = (host.argv1 ?? "").endsWith(".ts");
  const envFile = join(host.hxRoot, ".env");
  return [
    host.execPath,
    ...(fromSource
      ? [
          ...(host.exists(envFile) ? [`--env-file=${envFile}`] : []),
          join(host.hxRoot, "src", "cli.ts"),
        ]
      : []),
    "run",
    "--run-id",
    s.runId,
    ...(s.mode === "agentic" ? ["--agentic"] : []),
    ...(s.workflow ? ["--workflow", s.workflow] : []),
    ...(s.permissionMode ? ["--permission-mode", s.permissionMode] : []),
    ...(s.images ?? []).flatMap((p) => ["--image", p]),
    s.task,
  ];
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function readJson(path: string): Record<string, unknown> | null {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function readEvents(runDir: string): Record<string, unknown>[] {
  const p = join(runDir, "events.jsonl");
  if (!existsSync(p)) return [];
  const out: Record<string, unknown>[] = [];
  for (const line of readFileSync(p, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as Record<string, unknown>);
    } catch {
      // linha parcial (o run ainda está escrevendo): ignora
    }
  }
  return out;
}

function shortDetail(e: Record<string, unknown>): string {
  switch (e.kind) {
    case "llm_call":
      return `${str(e.model)} in=${num(e.inTokens)} out=${num(e.outTokens)} usd=${num(e.usd)}`;
    case "tool_call":
      return `${str(e.tool)}: ${str(e.result).slice(0, 160)}`;
    case "run_end":
    case "agentic_run_end":
      return `outcome=${str(e.outcome)}`;
    case "phase_done":
      return `${str(e.phase)} ok=${String(e.ok)}`;
    case "delegate_done":
    case "child_done":
      return `${str(e.agent)} ok=${String(e.ok)} ${str(e.reason)}`;
    default:
      return str(e.message ?? e.reason ?? e.outcome).slice(0, 160);
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * O pid ainda é deste run? (pid reciclado pelo sistema não pode receber o sinal). Com `/proc`
 * (Linux), a linha de comando do pid tem de citar o run. Sem `/proc` (Windows, SPEC-0014 P3), vale
 * o pid gravado no `process.json` do run — o chamador já confirmou que ele está vivo.
 */
export function pidOwnsRun(pid: number, runId: string, procDir = "/proc"): boolean {
  if (!existsSync(join(procDir, "self"))) return true;
  try {
    return readFileSync(join(procDir, String(pid), "cmdline"), "utf8").includes(runId);
  } catch {
    return false;
  }
}

export interface RunListItem {
  runId: string;
  projectDir: string;
  worktree: string;
  branch: string | null;
  state: RunStatus["state"];
  outcome: string | null;
  name: string;
  task: string;
  startedAt: string | null;
  usd: number;
}

function git(cwd: string, args: string[]): string {
  const p = Bun.spawnSync(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "ignore",
    windowsHide: true,
  });
  return p.exitCode === 0 ? p.stdout.toString() : "";
}

function currentBranch(dir: string): string | null {
  return git(dir, ["symbolic-ref", "--quiet", "--short", "HEAD"]).trim() || null;
}

/** `git worktree list --porcelain`: o principal e os outros, com a branch (null se destacado). */
function worktrees(dir: string): { path: string; branch: string | null }[] {
  const out: { path: string; branch: string | null }[] = [];
  for (const block of git(dir, ["worktree", "list", "--porcelain"]).split("\n\n")) {
    const path = /^worktree (.+)$/m.exec(block)?.[1];
    if (!path) continue;
    const ref = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1];
    out.push({ path, branch: ref ?? null });
  }
  return out.length > 0 ? out : [{ path: dir, branch: currentBranch(dir) }];
}

function firstLine(task: string): string {
  const head = task.split("\n").find((l) => l.trim()) ?? "";
  return head.replace(/^#\s*/, "").slice(0, 200);
}

export class RunControl {
  private readonly command: (s: LaunchSpec) => string[];
  private readonly env: Record<string, string>;
  private readonly startupWaitMs: number;
  private readonly admin: AdminDeps;

  constructor(
    deps: {
      command?: (s: LaunchSpec) => string[];
      env?: Record<string, string>;
      startupWaitMs?: number;
      /** Pausa/continuação/remoção (registro central em `$HX_HOME`); injetável nos testes. */
      admin?: AdminDeps;
    } = {},
  ) {
    this.admin = deps.admin ?? { home: globalConfigDir() };
    this.command = deps.command ?? defaultCommand;
    this.env = deps.env ?? (process.env as Record<string, string>);
    this.startupWaitMs = deps.startupWaitMs ?? STARTUP_WAIT_MS;
  }

  /** Pasta do projeto: absoluta e repositório git (o run faz snapshot e commit nela). */
  private projectDir(dir: string): string {
    if (!isAbsolute(dir)) throw new Error(`project_dir deve ser absoluto: ${dir}`);
    if (!existsSync(join(dir, ".git")))
      throw new Error(`project_dir não é um repositório git: ${dir}`);
    return dir;
  }

  private runDir(ref: RunRef): string {
    assertRunId(ref.run_id);
    return join(this.projectDir(ref.project_dir), ".ai", "runs", ref.run_id);
  }

  async start(args: StartArgs): Promise<StartResult> {
    let projectDir: string;
    try {
      projectDir = this.projectDir(args.project_dir);
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
    const task =
      args.task ??
      (args.task_file ? readFileSync(resolve(projectDir, args.task_file), "utf8") : undefined);
    if (!task?.trim()) return { ok: false, error: "informe task ou task_file" };
    // SPEC-0015 I2: relativas a project_dir; formato e teto o `hx run` valida antes do modelo.
    const images = (args.images ?? []).map((p) => resolve(projectDir, p));
    const missing = images.find((p) => !existsSync(p));
    if (missing) return { ok: false, error: `imagem não encontrada: ${missing}` };

    const runId = newRunId();
    const runDir = join(projectDir, ".ai", "runs", runId);
    mkdirSync(runDir, { recursive: true });
    const logPath = join(runDir, LOG_FILE);
    const spec: LaunchSpec = {
      runId,
      task,
      projectDir,
      mode: args.mode ?? "agentic",
      ...(args.workflow ? { workflow: args.workflow } : {}),
      ...(args.permission_mode ? { permissionMode: args.permission_mode } : {}),
      ...(images.length ? { images } : {}),
    };
    // A tarefa vai como argumento (argv), nunca por shell: metacaracteres são texto.
    const proc = Bun.spawn(this.command(spec), {
      cwd: projectDir,
      env: this.env,
      stdin: "ignore",
      stdout: Bun.file(logPath),
      stderr: Bun.file(logPath),
      // SPEC-0014 P3: destacado pelo próprio spawn (POSIX: sessão nova; Windows: sem console),
      // para o run sobreviver ao servidor MCP e à sessão que o chamou.
      detached: true,
      windowsHide: true,
    });
    proc.unref();
    const info: ProcessInfo = {
      pid: proc.pid,
      startedAt: new Date().toISOString(),
      mode: spec.mode,
    };
    // Mescla: o próprio run grava `procStart` e o scope no mesmo arquivo (kernel/pause.ts).
    mergeProcessInfo(runDir, info);

    // Até o run escrever o primeiro evento: se o processo morre antes (admissão recusada,
    // config inválida), devolve o motivo e não deixa uma pasta de run fantasma.
    const deadline = Date.now() + this.startupWaitMs;
    while (Date.now() < deadline) {
      if (existsSync(join(runDir, "events.jsonl"))) break;
      if (proc.exitCode !== null) {
        const log = existsSync(logPath) ? readFileSync(logPath, "utf8").slice(-2000) : "";
        rmSync(runDir, { recursive: true, force: true });
        return { ok: false, error: `o run saiu antes de começar (exit=${proc.exitCode})`, log };
      }
      await Bun.sleep(50);
    }
    return { ok: true, runId, runDir, pid: proc.pid, projectDir };
  }

  status(ref: RunRef): RunStatus {
    const runDir = this.runDir(ref);
    const events = readEvents(runDir);
    const info = readProcessInfo(runDir);
    const report = readJson(join(runDir, "report.json"));
    const end = events.find((e) => e.kind === "run_end" || e.kind === "agentic_run_end");
    const start = events.find((e) => e.kind === "run_start" || e.kind === "agentic_run_start");
    const pid = info ? info.pid : null;
    const isAlive = info !== null && alive(info.pid) && ownsRun(info, ref.run_id);
    const live = runLiveness(runDir, this.admin);
    const paused = live.paused;
    const pausing = live.pausing;
    const calls = events.filter((e) => e.kind === "llm_call");
    const now = Date.now() / 1000;
    const t0 = num(start?.ts ?? events[0]?.ts);
    const tLast = num(events.at(-1)?.ts);
    const spend = (report?.spend ?? end?.spend) as Record<string, unknown> | undefined;
    const state: RunStatus["state"] = !existsSync(runDir)
      ? "not_found"
      : end || report
        ? "finished"
        : paused
          ? "paused"
          : isAlive || (pid === null && events.length === 0)
            ? "running"
            : "stopped";
    const ccSession = existsSync(runDir) ? readCcSessionBlock(runDir, this.admin.home) : null;
    return {
      runId: ref.run_id,
      runDir,
      state,
      pausing,
      outcome: str(report?.outcome ?? end?.outcome) || null,
      failureClass: str(report?.failureClass ?? end?.failureClass) || null,
      name: resolveRunName(events, report).name,
      task: firstLine(str(start?.task)),
      startedAt: t0 ? new Date(t0 * 1000).toISOString() : null,
      elapsedS: t0 ? Math.round(((end ? tLast : now) - t0) * 10) / 10 : 0,
      lastEventAgeS: tLast ? Math.round((now - tLast) * 10) / 10 : null,
      usd: spend
        ? num(spend.usdEquivalent ?? spend.usd)
        : calls.reduce((s, c) => s + num(c.usd), 0),
      tokens: spend
        ? num(spend.tokens)
        : calls.reduce((s, c) => s + num(c.inTokens) + num(c.outTokens), 0),
      llmCalls: calls.length,
      pid,
      alive: isAlive,
      paused,
      lastEvents: this.short(events),
      ...(ccSession ? { ccSession } : {}),
    };
  }

  /** Espera o fim do run até `timeoutS` (teto 300 s); nunca segura o run, só lê o disco. */
  async wait(ref: RunRef, timeoutS: number): Promise<RunStatus> {
    const deadline = Date.now() + Math.min(Math.max(timeoutS, 0), MAX_WAIT_S) * 1000;
    for (;;) {
      const s = this.status(ref);
      if ((s.state !== "running" && s.state !== "paused") || Date.now() >= deadline) return s;
      await Bun.sleep(Math.min(WAIT_POLL_MS, Math.max(deadline - Date.now(), 10)));
    }
  }

  /** `report.json` do run terminado; para o `--agentic`, também a mensagem final do gerente. */
  report(ref: RunRef): {
    finished: boolean;
    state: string;
    report?: Record<string, unknown>;
    finalMessage?: string;
    ccSession?: CcSessionBlock;
  } {
    const s = this.status(ref);
    const report = readJson(join(s.runDir, "report.json"));
    if (s.state !== "finished" || !report) return { finished: false, state: s.state };
    // A mensagem final vem do report (sempre gravada no modo agêntico); o `output` dos eventos
    // só existe com captura de payload ligada e fica como reserva para runs antigos.
    const fromReport = str(report.finalMessage).trim() ? str(report.finalMessage) : "";
    const manager = fromReport
      ? null
      : readEvents(s.runDir)
          .filter((e) => e.kind === "llm_call" && e.agent === "manager" && str(e.output).trim())
          .at(-1);
    const finalMessage = fromReport || (manager ? str(manager.output) : "");
    return {
      finished: true,
      state: s.state,
      report,
      ...(finalMessage ? { finalMessage: finalMessage.slice(0, FINAL_MESSAGE_MAX) } : {}),
      ...(s.ccSession ? { ccSession: s.ccSession } : {}),
    };
  }

  /** Trace do run resumido por agente, filho e falha (Q63, `src/observability/run-inspect.ts`). */
  inspect(ref: RunRef, opts: InspectOptions = {}): RunInspection {
    return inspectRun(this.runDir(ref), { ccHome: this.admin.home, ...opts });
  }

  /**
   * Parada ordeira: SIGINT no processo do run, o mesmo caminho do Ctrl+C (`halted_user`, report e
   * state gravados). Idempotente: run já terminado, parado ou com pid de outro processo → nada.
   */
  interrupt(ref: RunRef): { signalled: boolean; state: string } {
    const s = this.status(ref);
    if ((s.state !== "running" && s.state !== "paused") || s.pid === null || !s.alive)
      return { signalled: false, state: s.state };
    // Congelado não trata o SIGINT: continua antes, para a parada ordeira acontecer.
    if (s.state === "paused") continueRun(s.runDir, this.admin);
    // Run em processo hospedeiro (servidor MCP, sessão interativa): SIGINT mataria o hospedeiro.
    if (readProcessInfo(s.runDir)?.cooperative) {
      requestInterrupt(s.runDir, "hx_interrupt");
      return { signalled: true, state: s.state };
    }
    process.kill(s.pid, "SIGINT");
    return { signalled: true, state: s.state };
  }

  /** `hx_pause`: congela o run (freezer do cgroup ou SIGSTOP); repetir não faz nada. */
  pause(ref: RunRef): { ok: boolean; message: string; state: string } {
    const r = pauseRun(this.runDir(ref), this.admin);
    return { ok: r.ok, message: r.message, state: r.state ?? this.status(ref).state };
  }

  /** `hx_continue`: descongela; o tempo pausado não conta nos limites do run. */
  resume(ref: RunRef): { ok: boolean; message: string; state: string } {
    const r = continueRun(this.runDir(ref), this.admin);
    return { ok: r.ok, message: r.message, state: r.state ?? this.status(ref).state };
  }

  /** `hx_delete_run`: apaga a pasta do run e marca `deleted` no registro central. */
  async deleteRun(ref: RunRef, force: boolean): Promise<{ ok: boolean; message: string }> {
    const r = await deleteRun(this.runDir(ref), { force }, this.admin);
    return { ok: r.ok, message: r.message };
  }

  /** `hx_forget_project`: esquece o projeto (e, com `deleteRuns`, apaga só os `.ai/runs/<id>` dele). */
  async forgetProject(
    projectDir: string,
    opts: { deleteRuns: boolean; force: boolean },
  ): Promise<{ ok: boolean; message: string }> {
    if (!isAbsolute(projectDir))
      return { ok: false, message: `project_dir deve ser absoluto: ${projectDir}` };
    const r = await forgetProject(projectDir, opts, this.admin);
    return { ok: r.ok, message: r.message };
  }

  /** Runs do projeto e (por padrão) dos worktrees git dele, mais novo primeiro. */
  runs(args: { project_dir: string; include_worktrees?: boolean; limit?: number }): RunListItem[] {
    const projectDir = this.projectDir(args.project_dir);
    const trees =
      args.include_worktrees === false
        ? [{ path: projectDir, branch: currentBranch(projectDir) }]
        : worktrees(projectDir);
    const items: RunListItem[] = [];
    for (const t of trees) {
      const runsDir = join(t.path, ".ai", "runs");
      if (!existsSync(runsDir)) continue;
      for (const id of readdirSync(runsDir)) {
        if (!statSync(join(runsDir, id)).isDirectory()) continue;
        const s = this.status({ run_id: id, project_dir: t.path });
        items.push({
          runId: id,
          projectDir: t.path,
          worktree: basename(t.path),
          branch: t.branch,
          state: s.state,
          outcome: s.outcome,
          name: s.name,
          task: s.task,
          startedAt: s.startedAt,
          usd: s.usd,
        });
      }
    }
    items.sort((x, y) => (x.runId < y.runId ? 1 : x.runId > y.runId ? -1 : 0));
    return items.slice(0, Math.max(1, args.limit ?? DEFAULT_RUNS_LIMIT));
  }

  private short(events: Record<string, unknown>[]): ShortEvent[] {
    return events.slice(-LAST_EVENTS).map((e) => ({
      seq: num(e.seq),
      ts: num(e.ts),
      kind: str(e.kind),
      ...(e.agent ? { agent: str(e.agent) } : {}),
      detail: shortDetail(e),
    }));
  }
}
