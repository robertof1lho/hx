// Leitor puro da pasta de um run do hx (.ai/runs/<runId>/).
// Nunca escreve; recebe caminhos por parâmetro (sem caminho fixo da máquina).
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { ccSessionIdOf } from "./cc-sessions.ts";

export interface RunSummary {
  runId: string;
  task: string;
  outcome: string;
  phases: string[];
  usdEquivalent: number;
  tokens: number;
  cacheHitRate: number;
  elapsedS: number;
  startedAt: string | null;
  endedAt: string | null;
  /** Horário (ISO) do último evento do run; base do estado "parado" nas interfaces. */
  lastEventAt: string | null;
  failureClass: string | null;
  warnings: string[];
  /** Basename da pasta do worktree em que o run está (da raiz, para o worktree principal). */
  worktree: string;
  /** Branch do worktree (`refs/heads/x` → `x`); null se detached/desconhecida. */
  branch: string | null;
  /** Run congelado por `hx pause` (`pause.json`), sem fim gravado: não é run parado nem abandonado. */
  paused: boolean;
  /** Sessão do Claude Code que começou o run (`cc-session.json`, ADR-0040 do hx); só quando houver. */
  ccSessionId?: string;
}

interface RunSpend {
  usdEquivalent?: number;
  tokens?: number;
  cacheHitRate?: number;
  elapsedS?: number;
}

interface RunEvent {
  kind?: string;
  ts?: number | string;
  task?: string;
  phase?: string;
  outcome?: string;
  spend?: RunSpend;
  failureClass?: string | null;
}

interface ReportJson {
  outcome?: string;
  spend?: RunSpend;
  failureClass?: string | null;
}

const TASK_MAX_LEN = 80;

// Títulos de seção do formato de tarefa do hx (docs/templates/TAREFA.md): não descrevem a tarefa.
// Os títulos em inglês valem desde 2026-10-06 (prompts do hx 100% em inglês); os em português seguem
// aceitos para runs antigos.
const SECOES_TAREFA = new Set([
  "objetivo", "contexto", "escopo", "criterios", "pronto quando", "relatorio",
  "goal", "context", "scope", "criteria", "done when", "report",
]);
const dobra = (s: string): string =>
  s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

// Primeira linha não vazia sem `#`; um título genérico de seção TAREFA (`## Objetivo`) é pulado.
export function deriveTask(raw: string): string {
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const semHash = trimmed.replace(/^#+\s*/, "");
    if (semHash.length === 0) continue;
    if (semHash !== trimmed && SECOES_TAREFA.has(dobra(semHash))) continue;
    return semHash.slice(0, TASK_MAX_LEN);
  }
  return "";
}

function readEvents(runDir: string, warnings: string[]): RunEvent[] {
  const path = join(runDir, "events.jsonl");
  if (!existsSync(path)) return [];
  const raw = readFileSync(path, "utf8");
  const events: RunEvent[] = [];
  const lines = raw.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line === undefined) continue;
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    try {
      events.push(JSON.parse(trimmed) as RunEvent);
    } catch {
      warnings.push(`events.jsonl: linha ${i + 1} inválida, ignorada`);
    }
  }
  return events;
}

function readReport(runDir: string, warnings: string[]): ReportJson | null {
  const path = join(runDir, "report.json");
  if (!existsSync(path)) return null;
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      warnings.push("report.json: conteúdo não é um objeto, ignorado");
      return null;
    }
    return parsed as ReportJson;
  } catch {
    warnings.push("report.json: JSON inválido, ignorado");
    return null;
  }
}

// `ts` real do hx é número (segundos desde a época, com fração); fixtures antigas usam texto ISO.
// Sempre devolve texto ISO 8601 (UTC) ou null.
export function toIso(ts: unknown): string | null {
  let ms: number;
  if (typeof ts === "number") {
    ms = Math.round(ts * 1000);
  } else if (typeof ts === "string") {
    ms = Date.parse(ts);
  } else {
    return null;
  }
  if (!Number.isFinite(ms)) return null;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * `hx pause` grava `<runDir>/pause.json` com `paused: true` enquanto o run está congelado (quem
 * pausa é outro processo; o run congelado não escreve). Ausente ou ilegível = não pausado.
 */
export function pausedFromText(text: string | null): boolean {
  if (text === null) return false;
  try {
    const o: unknown = JSON.parse(text);
    return typeof o === "object" && o !== null && (o as Record<string, unknown>).paused === true;
  } catch {
    return false;
  }
}

export function isPaused(runDir: string): boolean {
  const path = join(runDir, "pause.json");
  if (!existsSync(path)) return false;
  try {
    return pausedFromText(readFileSync(path, "utf8"));
  } catch {
    return false;
  }
}

// runId começa com AAAAMMDDTHHMMSS (UTC); usado quando não há run_start.
function isoFromRunId(runId: string): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})/.exec(runId);
  if (m === null) return null;
  return toIso(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`);
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

/** Gasto parcial de um run sem `spend`: soma dos `llm_call` (cache pelo `cachedTokens` do hx Q54). */
function partialSpend(events: RunEvent[], startTs: number | string | undefined): RunSpend | undefined {
  const calls = events.filter((e) => e.kind === "llm_call") as (RunEvent & Record<string, unknown>)[];
  if (calls.length === 0) return undefined;
  let usd = 0;
  let input = 0;
  let output = 0;
  let cached = 0;
  for (const c of calls) {
    usd += num(c.usd);
    input += num(c.inTokens);
    output += num(c.outTokens);
    cached += num(c.cachedTokens);
  }
  const start = typeof startTs === "number" ? startTs : num(events[0]?.ts);
  const last = num(events[events.length - 1]?.ts);
  return {
    usdEquivalent: usd,
    tokens: input + output,
    cacheHitRate: input > 0 ? cached / input : 0,
    elapsedS: start > 0 && last >= start ? last - start : 0,
  };
}

export function readRun(runDir: string): RunSummary {
  const runId = basename(runDir);
  const warnings: string[] = [];
  const hasEvents = existsSync(join(runDir, "events.jsonl"));
  const hasReport = existsSync(join(runDir, "report.json"));
  const events = readEvents(runDir, warnings);

  // Runs --agentic gravam agentic_run_start/agentic_run_end no lugar de run_start/run_end.
  const runStart = events.find((e) => e.kind === "run_start" || e.kind === "agentic_run_start");
  const runEnd = events.find((e) => e.kind === "run_end" || e.kind === "agentic_run_end");
  const phases = events
    .filter((e): e is RunEvent & { phase: string } => e.kind === "phase_done" && typeof e.phase === "string")
    .map((e) => e.phase);

  const task = typeof runStart?.task === "string" ? deriveTask(runStart.task) : "";
  const startedAt = toIso(runStart?.ts);
  const endedAt = toIso(runEnd?.ts);
  const lastEventAt = events.length > 0 ? toIso(events[events.length - 1]?.ts) : null;

  const report = readReport(runDir, warnings);
  let outcome = report?.outcome ?? runEnd?.outcome ?? "running";
  if (!hasEvents && !hasReport) {
    outcome = "empty";
    warnings.push("pasta de run vazia: sem events.jsonl e sem report.json");
  }
  // Run em andamento ainda não tem `spend` (só sai no run_end/report): soma os llm_call até agora,
  // senão a lista mostra US$ 0,00 e 0 tokens enquanto o run trabalha (visto no terminal real).
  const spend = report?.spend ?? runEnd?.spend ?? partialSpend(events, runStart?.ts);
  const failureClass = report?.failureClass ?? runEnd?.failureClass ?? null;

  const ccSessionId = ccSessionIdOf(runDir);
  return {
    runId,
    task,
    outcome,
    phases,
    usdEquivalent: spend?.usdEquivalent ?? 0,
    tokens: spend?.tokens ?? 0,
    cacheHitRate: spend?.cacheHitRate ?? 0,
    elapsedS: spend?.elapsedS ?? 0,
    startedAt,
    endedAt,
    lastEventAt,
    failureClass,
    warnings,
    // Padrão a partir do caminho `<raiz>/.ai/runs/<runId>`; `listRuns` sobrescreve com o worktree real.
    worktree: basename(dirname(dirname(dirname(resolve(runDir))))),
    branch: null,
    paused: runEnd === undefined && !hasReport && isPaused(runDir),
    ...(ccSessionId !== null ? { ccSessionId } : {}),
  };
}

export interface Worktree {
  path: string;
  branch: string | null;
}

/** Executa um comando e devolve o stdout; null em falha. Injetável nos testes. */
export type GitRunner = (cmd: string[]) => string | null;

export const realGit: GitRunner = (cmd) => {
  // `git -C <dir> ...` só roda em pasta que é raiz de repositório/worktree (tem `.git`); senão, "falha".
  const dir = cmd[0] === "git" && cmd[1] === "-C" ? cmd[2] : undefined;
  if (dir !== undefined && !existsSync(join(dir, ".git"))) return null;
  try {
    const r = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "ignore" });
    return r.exitCode === 0 ? r.stdout.toString() : null;
  } catch {
    return null;
  }
};

// Saída de `git worktree list --porcelain`: blocos separados por linha vazia
// (`worktree <caminho>`, `HEAD ...`, `branch refs/heads/x` | `detached` | `bare`).
export function parseWorktrees(out: string): Worktree[] {
  const list: Worktree[] = [];
  for (const block of out.split(/\n\s*\n/)) {
    let path: string | null = null;
    let branch: string | null = null;
    for (const line of block.split("\n")) {
      if (line.startsWith("worktree ")) path = line.slice("worktree ".length).trim();
      else if (line.startsWith("branch ")) branch = line.slice("branch ".length).trim().replace(/^refs\/heads\//, "");
    }
    if (path !== null && path !== "") list.push({ path, branch });
  }
  return list;
}

function samePath(a: string, b: string): boolean {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return resolve(a) === resolve(b);
  }
}

/** Worktrees do projeto; o primeiro é sempre a raiz. Falha do git = só a raiz. */
export function listWorktrees(projectRoot: string, git: GitRunner = realGit): Worktree[] {
  let out: string | null = null;
  try {
    out = git(["git", "-C", projectRoot, "worktree", "list", "--porcelain"]);
  } catch {
    out = null;
  }
  const root: Worktree = { path: projectRoot, branch: null };
  if (out === null) return [root];
  const parsed = parseWorktrees(out);
  const main = parsed[0];
  // Raiz que é só uma subpasta de um repositório (não o topo de um worktree): não varre os do repositório.
  if (main === undefined || !samePath(main.path, projectRoot)) return [root];
  root.branch = main.branch;
  const rest = parsed.slice(1).filter((w) => !samePath(w.path, projectRoot));
  return [root, ...rest];
}

function runsOf(root: string, branch: string | null): RunSummary[] {
  const runsDir = join(root, ".ai", "runs");
  if (!existsSync(runsDir)) return [];
  const dirs = readdirSync(runsDir).filter((name) => {
    try {
      return statSync(join(runsDir, name)).isDirectory();
    } catch {
      return false;
    }
  });
  return dirs.map((name) => ({ ...readRun(join(runsDir, name)), worktree: basename(resolve(root)), branch }));
}

/** Pasta de run `<runId>` em algum worktree do projeto, com o worktree a que pertence. */
export function findRunDir(
  projectRoot: string,
  runId: string,
  git: GitRunner = realGit,
): { runDir: string; worktree: string; branch: string | null } | null {
  for (const wt of listWorktrees(projectRoot, git)) {
    const runDir = join(wt.path, ".ai", "runs", runId);
    try {
      if (statSync(runDir).isDirectory()) return { runDir, worktree: basename(resolve(wt.path)), branch: wt.branch };
    } catch {
      // segue para o próximo worktree
    }
  }
  return null;
}

// Inclui as `.ai/runs` de todos os worktrees git do projeto (`git` injetável; falha = só a raiz).
export function listRuns(projectRoot: string, git: GitRunner = realGit): RunSummary[] {
  const summaries: RunSummary[] = [];
  const seen = new Set<string>();
  for (const wt of listWorktrees(projectRoot, git)) {
    for (const s of runsOf(wt.path, wt.branch)) {
      const key = `${s.worktree}/${s.runId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      summaries.push(s);
    }
  }
  const sortKey = (s: RunSummary): string => s.startedAt ?? isoFromRunId(s.runId) ?? "";
  summaries.sort((a, b) => {
    const byStart = sortKey(b).localeCompare(sortKey(a));
    return byStart !== 0 ? byStart : b.runId.localeCompare(a.runId);
  });
  return summaries;
}

/** Aplica worktree/branch a um resumo lido diretamente de `readRun`. */
export function withWorktree(summary: RunSummary, worktree: string, branch: string | null): RunSummary {
  return { ...summary, worktree, branch };
}
