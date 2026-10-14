// decisão: ADR-0039 (pausar, continuar e apagar runs de fora deles)
// Pausar, continuar e apagar um run a partir de OUTRO processo (`hx pause|continue|runs rm`, o MCP
// e o observatório, que chama o CLI). O run pausado está congelado e não escreve nada: os eventos
// `run_paused`/`run_continued` e o `pause.json` saem daqui. Nunca lança: todo resultado é uma
// mensagem em pt-BR para o operador (o MCP a repassa ao modelo).
import {
  appendFileSync,
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import {
  type FreezeDeps,
  type RunProcessInfo,
  descendantsOf,
  freezeRun,
  procStartOf,
  readPause,
  readProcessInfo,
  requestInterrupt,
  thawRun,
  writePause,
} from "../kernel/pause.ts";
import { appendRunIndexDeleted, appendRunIndexNamed, readRunIndex } from "./run-index.ts";
import { NAME_OVERRIDE_FILE, clipRunName } from "./run-name.ts";

const END_KINDS = new Set([
  "run_end",
  "agentic_run_end",
  "workflow_end",
  "session_end",
  "session_close",
]);
const TAIL_BYTES = 256 * 1024;
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export interface AdminDeps extends FreezeDeps {
  /** `$HX_HOME` (registro central de runs). */
  home: string;
  now?: () => number;
  alive?: (pid: number) => boolean;
  /** Espera pela saída do run interrompido por `--force` (ms). */
  stopWaitMs?: number;
}

export interface AdminResult {
  ok: boolean;
  message: string;
  state?: RunLiveState;
  method?: string;
}

export type RunLiveState = "running" | "paused" | "finished" | "stopped" | "not_found";

function defaultAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM: existe, mas é de outro usuário.
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * O pid ainda é deste run? (pid reciclado não pode receber sinal). Com `procStart` gravado pelo
 * run, compara o `starttime` do `/proc`; senão, a linha de comando tem de citar o run (runs do
 * MCP). Sem `/proc` (Windows, macOS), vale o pid gravado — o chamador já viu que ele vive.
 */
export function ownsRun(info: RunProcessInfo, runId: string, procDir = "/proc"): boolean {
  if (!existsSync(join(procDir, "self"))) return true;
  if (info.procStart !== undefined) return procStartOf(info.pid, procDir) === info.procStart;
  try {
    return readFileSync(join(procDir, String(info.pid), "cmdline"), "utf8").includes(runId);
  } catch {
    return false;
  }
}

/** Fim do `events.jsonl` (até 256 KB): o fim do run e o último `seq` moram ali. */
function tail(path: string): string {
  try {
    const size = statSync(path).size;
    const len = Math.min(size, TAIL_BYTES);
    const fd = openSync(path, "r");
    try {
      const buf = Buffer.alloc(len);
      readSync(fd, buf, 0, len, size - len);
      return buf.toString("utf8");
    } finally {
      closeSync(fd);
    }
  } catch {
    return "";
  }
}

function tailEvents(runDir: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const line of tail(join(runDir, "events.jsonl")).split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as Record<string, unknown>);
    } catch {
      // primeira linha cortada pelo corte do tail, ou linha parcial
    }
  }
  return out;
}

export interface RunLiveness {
  state: RunLiveState;
  pid: number | null;
  alive: boolean;
  /** Pausado de fato: congelado, ou cooperativo com o `run_pause_ack` já escrito pelo run. */
  paused: boolean;
  /** Pausa cooperativa pedida e ainda não reconhecida pelo run ("pausando…"). */
  pausing: boolean;
  info: RunProcessInfo | null;
  /** Idade do último evento (s); `null` sem eventos. */
  lastEventAgeS: number | null;
}

/** Estado vivo do run pelo disco e pelo processo gravado no `process.json`. */
export function runLiveness(
  runDir: string,
  deps: Pick<AdminDeps, "alive" | "procDir" | "now"> = {},
): RunLiveness {
  if (!existsSync(runDir)) {
    return {
      state: "not_found",
      pid: null,
      alive: false,
      paused: false,
      pausing: false,
      info: null,
      lastEventAgeS: null,
    };
  }
  const events = tailEvents(runDir);
  const finished =
    existsSync(join(runDir, "report.json")) || events.some((e) => END_KINDS.has(String(e.kind)));
  const info = readProcessInfo(runDir);
  const isAlive =
    info !== null &&
    (deps.alive ?? defaultAlive)(info.pid) &&
    ownsRun(info, basename(runDir), deps.procDir);
  const pauseState = readPause(runDir);
  const requested = isAlive && pauseState.paused;
  // Cooperativa: só vale "pausado" depois que o laço do run reconheceu (`run_pause_ack`).
  const coopPending =
    requested &&
    pauseState.method === "cooperative" &&
    !events.some((e) => e.kind === "run_pause_ack" && e.since === pauseState.since);
  const paused = requested && !coopPending;
  const pausing = coopPending;
  const lastTs = Number(events.at(-1)?.ts);
  const now = (deps.now ?? Date.now)() / 1000;
  const lastEventAgeS = Number.isFinite(lastTs) && lastTs > 0 ? Math.max(0, now - lastTs) : null;
  // Run cooperativo vive no hospedeiro: o processo segue vivo depois do fim do run.
  const state: RunLiveState =
    finished && (!isAlive || info?.cooperative === true)
      ? "finished"
      : paused
        ? "paused"
        : isAlive
          ? "running"
          : finished
            ? "finished"
            : "stopped";
  const over = state === "finished";
  return {
    state,
    pid: info?.pid ?? null,
    alive: isAlive && !(over && info?.cooperative === true),
    paused: paused && !over,
    pausing: pausing && !over,
    info,
    lastEventAgeS,
  };
}

/**
 * Acrescenta um evento ao `events.jsonl` do run no formato do EventLog, com `seq` = último + 1.
 * Só com o run congelado (pausa) ou parado: não há escrita concorrente; o EventLog do run, ao
 * voltar, percebe a linha alheia e continua a numeração depois dela.
 */
export function appendRunEvent(
  runDir: string,
  kind: string,
  fields: Record<string, unknown>,
): void {
  const events = tailEvents(runDir);
  let seq = 0;
  for (const e of events) if (typeof e.seq === "number" && e.seq > seq) seq = e.seq;
  const rec = {
    ts: Math.round(Date.now() / 10) / 100,
    runId: basename(runDir),
    seq: seq + 1,
    kind,
    ...fields,
  };
  appendFileSync(join(runDir, "events.jsonl"), `${JSON.stringify(rec)}\n`, "utf8");
}

const label: Record<RunLiveState, string> = {
  running: "rodando",
  paused: "pausado",
  finished: "terminado",
  stopped: "parado (processo não está vivo)",
  not_found: "não encontrado",
};

/**
 * Run em processo hospedeiro: nada é congelado. O pedido vai no `pause.json` e o laço do run o
 * cumpre na próxima fronteira (iteração ou ferramenta); uma chamada de modelo ou um comando em
 * voo termina antes. Quem escreve os eventos (`run_paused`, `run_pause_ack`, `run_continued`) é o
 * próprio run, que não está congelado e escreve no mesmo `events.jsonl`.
 */
function pauseCooperative(runDir: string, id: string, deps: AdminDeps): AdminResult {
  const prev = readPause(runDir);
  writePause(runDir, {
    paused: true,
    since: (deps.now ?? Date.now)(),
    method: "cooperative",
    target: null,
    cgroup: null,
    intervals: prev.intervals,
  });
  return {
    ok: true,
    message: `run ${id} pausando: o laço do run para na próxima fronteira (a chamada de modelo ou o comando em voo termina antes)`,
    state: "running",
    method: "cooperative",
  };
}

/** `hx pause`: congela o run vivo e registra `run_paused`. Repetir não faz nada. */
export function pauseRun(runDir: string, deps: AdminDeps): AdminResult {
  try {
    const live = runLiveness(runDir, deps);
    const id = basename(runDir);
    if (live.state === "paused")
      return { ok: true, message: `run ${id} já está pausado`, state: "paused" };
    if (live.pausing)
      return {
        ok: true,
        message: `run ${id} já está pausando (aguarda a próxima fronteira)`,
        state: "running",
      };
    if (live.state !== "running" || !live.info) {
      return {
        ok: false,
        message: `run ${id} não está rodando (${label[live.state]})`,
        state: live.state,
      };
    }
    if (live.info.cooperative) return pauseCooperative(runDir, id, deps);
    const frozen = freezeRun(live.info, deps);
    if (!frozen.ok) return { ok: false, message: frozen.error, state: live.state };
    const now = (deps.now ?? Date.now)();
    const prev = readPause(runDir);
    try {
      appendRunEvent(runDir, "run_paused", {
        method: frozen.method,
        target: frozen.target,
        by: "hx pause",
      });
      writePause(runDir, {
        paused: true,
        since: now,
        method: frozen.method,
        target: frozen.target,
        cgroup: frozen.cgroup,
        intervals: prev.intervals,
      });
    } catch (e) {
      // Sem registro, a pausa ficaria invisível: desfaz o congelamento.
      thawRun(
        {
          ...prev,
          paused: true,
          since: now,
          method: frozen.method,
          target: frozen.target,
          cgroup: frozen.cgroup,
        },
        live.info,
        deps,
      );
      return {
        ok: false,
        message: `não consegui registrar a pausa: ${String(e)}`,
        state: live.state,
      };
    }
    const how = frozen.method === "freezer" ? `freezer do cgroup (${frozen.target})` : "SIGSTOP";
    return {
      ok: true,
      message: `run ${id} pausado por ${how}`,
      state: "paused",
      method: frozen.method,
    };
  } catch (e) {
    return { ok: false, message: `falha ao pausar: ${String(e)}` };
  }
}

/** `hx continue`: fecha a pausa (o run desconta o intervalo dos limites) e descongela. */
export function continueRun(runDir: string, deps: AdminDeps): AdminResult {
  try {
    const id = basename(runDir);
    const live = runLiveness(runDir, deps);
    const state = readPause(runDir);
    if (!state.paused) {
      return {
        ok: live.state === "running",
        message: `run ${id} não está pausado (${label[live.state]})`,
        state: live.state,
      };
    }
    const now = (deps.now ?? Date.now)();
    const since = state.since ?? now;
    const closed = {
      ...state,
      paused: false,
      since: null,
      intervals: [...state.intervals, { from: since, to: Math.max(since, now) }],
    };
    if (!live.alive) {
      // O processo morreu congelado (kill de fora): só fecha o registro.
      writePause(runDir, closed);
      return {
        ok: false,
        message: `run ${id} não está mais vivo; pausa encerrada no registro`,
        state: live.state,
      };
    }
    // Registro antes do descongelamento: ao voltar, o run já lê a pausa fechada. No cooperativo
    // o próprio run escreve `run_continued` ao sair da espera.
    if (state.method !== "cooperative") {
      appendRunEvent(runDir, "run_continued", {
        pausedS: Math.round((now - since) / 100) / 10,
        by: "hx continue",
      });
    }
    writePause(runDir, closed);
    const thawed = thawRun(state, live.info, deps);
    if (!thawed.ok) {
      writePause(runDir, state);
      return { ok: false, message: thawed.error, state: "paused" };
    }
    return {
      ok: true,
      message: `run ${id} continuou depois de ${Math.round((now - since) / 1000)} s pausado`,
      state: "running",
    };
  } catch (e) {
    return { ok: false, message: `falha ao continuar: ${String(e)}` };
  }
}

/**
 * A pasta é mesmo `<projeto>/.ai/runs/<id>` (sem link simbólico no caminho final)? Nada fora
 * dela é apagado.
 */
export function safeRunDir(runDir: string): string | null {
  const abs = resolve(runDir);
  const id = basename(abs);
  if (!RUN_ID.test(id) || id === "." || id === "..") return null;
  if (basename(dirname(abs)) !== "runs" || basename(dirname(dirname(abs))) !== ".ai") return null;
  try {
    if (lstatSync(abs).isSymbolicLink() || !lstatSync(abs).isDirectory()) return null;
    const real = realpathSync(abs);
    if (basename(real) !== id || basename(dirname(real)) !== "runs") return null;
    return real;
  } catch {
    return null;
  }
}

/** Acrescenta `name`/`nameSource` a um JSON do run que já existe (report/state); senão nada. */
function stampName(path: string, name: string): void {
  if (!existsSync(path)) return;
  const rec = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  if (!rec || typeof rec !== "object" || Array.isArray(rec)) return;
  writeFileSync(path, JSON.stringify({ ...rec, name, nameSource: "manual" }, null, 2), "utf8");
}

/**
 * `hx runs rename <id> "<nome>"`: nome manual do run. Vai no `name.json` (o run vivo o lê antes de
 * gravar report/state, então o nome manual não é sobrescrito), no report/state que já existirem,
 * num `run_named` do events.jsonl (o observatório lê o último) e numa linha `named` do registro.
 */
export function renameRun(runDir: string, rawName: string, deps: AdminDeps): AdminResult {
  const id = basename(runDir);
  const name = clipRunName(rawName.replace(/[\r\n]+/g, " "));
  if (!name) return { ok: false, message: "nome vazio" };
  if (!existsSync(join(runDir, "events.jsonl")) && !existsSync(join(runDir, "report.json")))
    return { ok: false, message: `run ${id} não encontrado em ${runDir}` };
  try {
    const at = new Date((deps.now ?? Date.now)()).toISOString();
    writeFileSync(join(runDir, NAME_OVERRIDE_FILE), JSON.stringify({ name, at }, null, 2), "utf8");
    stampName(join(runDir, "report.json"), name);
    stampName(join(runDir, "state.json"), name);
    if (existsSync(join(runDir, "events.jsonl")))
      appendRunEvent(runDir, "run_named", { name, source: "manual" });
    appendRunIndexNamed(deps.home, { runId: id, name, source: "manual" });
    return { ok: true, message: `run ${id} renomeado: ${name}` };
  } catch (e) {
    return { ok: false, message: `falha ao renomear: ${String(e)}` };
  }
}

/**
 * `hx runs rm <id> [--force]`: apaga a pasta do run (com o repositório do snapshot) e acrescenta
 * `deleted` ao registro central. Run rodando ou pausado é recusado; com `force`, é interrompido
 * antes (SIGINT, o caminho do Ctrl+C; pausado, continua primeiro para poder sair).
 */
export async function deleteRun(
  runDir: string,
  opts: { force?: boolean },
  deps: AdminDeps,
): Promise<AdminResult> {
  try {
    const id = basename(runDir);
    const safe = safeRunDir(runDir);
    if (!existsSync(runDir)) {
      return {
        ok: false,
        message: `run ${id} não encontrado em ${dirname(runDir)}`,
        state: "not_found",
      };
    }
    if (!safe)
      return { ok: false, message: `recusado: ${runDir} não é uma pasta de run (.ai/runs/<id>)` };
    let live = runLiveness(safe, deps);
    if (live.alive) {
      if (!opts.force) {
        return {
          ok: false,
          message: `run ${id} está ${label[live.state]}: interrompa antes (hx_interrupt) ou use --force`,
          state: live.state,
        };
      }
      const stopped = await stopRun(safe, live, deps);
      if (!stopped)
        return {
          ok: false,
          message: `run ${id} não parou a tempo; nada foi apagado`,
          state: live.state,
        };
      live = runLiveness(safe, deps);
    } else if (
      live.state === "stopped" &&
      live.info === null &&
      (live.lastEventAgeS ?? Number.POSITIVE_INFINITY) < 120 &&
      !opts.force
    ) {
      // Run sem process.json (anterior a este registro) com atividade recente: pode estar vivo.
      return {
        ok: false,
        message: `run ${id} teve atividade há ${Math.round(live.lastEventAgeS ?? 0)} s e não dá para saber se está vivo; use --force`,
        state: live.state,
      };
    }
    rmSync(safe, { recursive: true, force: true });
    try {
      appendRunIndexDeleted(deps.home, { runId: id, runDir: safe });
    } catch (e) {
      return {
        ok: true,
        message: `run ${id} apagado; o registro central não foi marcado: ${String(e)}`,
        state: "not_found",
      };
    }
    return { ok: true, message: `run ${id} apagado (${safe})`, state: "not_found" };
  } catch (e) {
    return { ok: false, message: `falha ao apagar: ${String(e)}` };
  }
}

/**
 * Sessão interativa interrompida e sem turno em curso: ela segue aberta (espera o operador), então
 * não há evento de fim; o que importa é que nenhum turno está rodando.
 */
function interactiveSettled(runDir: string): boolean {
  const events = tailEvents(runDir);
  if (
    !events.some((e) => e.kind === "session_open") ||
    !events.some((e) => e.kind === "run_interrupted")
  )
    return false;
  const count = (k: string) => events.filter((e) => e.kind === k).length;
  return count("session_turn_end") >= count("session_turn_start");
}

/**
 * Parada de run cooperativo: nunca sinal no pid (é o servidor MCP ou a sessão interativa, que
 * hospedam outras coisas). O run vê o `interrupt.json` na próxima fronteira, encerra em
 * `halted_user` e grava report/fim; esperamos esse fim.
 */
async function stopCooperative(runDir: string, deps: AdminDeps): Promise<boolean> {
  requestInterrupt(runDir, "hx");
  const deadline = Date.now() + (deps.stopWaitMs ?? 30_000);
  for (;;) {
    if (runLiveness(runDir, deps).state === "finished" || interactiveSettled(runDir)) {
      // O fim do run grava report/state logo depois do evento: não apagar a pasta no meio.
      await Bun.sleep(200);
      return true;
    }
    if (Date.now() >= deadline) return false;
    await Bun.sleep(50);
  }
}

async function stopRun(runDir: string, live: RunLiveness, deps: AdminDeps): Promise<boolean> {
  const info = live.info;
  if (!info) return false;
  const alive = deps.alive ?? defaultAlive;
  const kill = deps.kill ?? ((pid: number, sig: NodeJS.Signals) => process.kill(pid, sig));
  if (live.info?.cooperative) return stopCooperative(runDir, deps);
  if (live.paused) continueRun(runDir, deps);
  const waitMs = deps.stopWaitMs ?? 30_000;
  const gone = async (ms: number): Promise<boolean> => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      if (!alive(info.pid)) return true;
      await Bun.sleep(50);
    }
    return !alive(info.pid);
  };
  // Parada ordeira (report gravado), depois o 2º SIGINT que força a saída, por fim SIGKILL.
  for (const [sig, ms] of [
    ["SIGINT", waitMs],
    ["SIGINT", 3000],
    ["SIGKILL", 3000],
  ] as const) {
    // No SIGKILL, a árvore também: sem a parada ordeira, ninguém mais mata os filhos.
    const extra = sig === "SIGKILL" ? descendantsOf(info.pid, deps.procDir) : [];
    try {
      kill(info.pid, sig);
    } catch {
      return true; // já saiu
    }
    for (const p of extra) {
      try {
        kill(p, "SIGKILL");
      } catch {
        // já saiu
      }
    }
    if (await gone(ms)) return true;
  }
  return false;
}

/** Pasta do run: `<raiz>/.ai/runs/<id>`, ou a do registro central quando não está ali. */
export function locateRunDir(runId: string, root: string, home: string): string {
  const local = join(resolve(root), ".ai", "runs", runId);
  if (existsSync(local)) return local;
  const found = readRunIndex(home, { includeForgotten: true }).find((r) => r.runId === runId);
  return found && existsSync(found.runDir) ? found.runDir : local;
}

export function isRunId(id: string): boolean {
  return RUN_ID.test(id) && id !== "." && id !== "..";
}
