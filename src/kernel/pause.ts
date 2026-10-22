// decisão: ADR-0039 (pausar/continuar runs; observatório no repositório do hx)
// Pausa de um run (`hx pause` / `hx continue`): o processo do run fica congelado e não consome
// nada; quem pausa e quem continua é OUTRO processo (CLI, MCP, observatório), porque o congelado
// não roda código. O estado fica em `<runDir>/pause.json`, lido por quem mostra o status e pelo
// próprio run ao continuar, para descontar o tempo pausado dos limites de parede e ociosidade (Q51).
//
// Congelamento, em ordem de preferência:
// 1. freezer do cgroup v2 do scope do run (`hx-run-<pid>-*.scope`, ver resources.ts):
//    `systemctl --user freeze <unit>`; se o systemd recusar, `cgroup.freeze` = 1 direto.
// 2. sem scope próprio (cgroup desligado, run filho que divide o scope do pai, outra plataforma):
//    SIGSTOP/SIGCONT no grupo de processos do run, ou na árvore de processos dele quando o run não
//    lidera o próprio grupo (um grupo alheio levaria o terminal ou o pai junto).
import {
  existsSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

export const PAUSE_FILE = "pause.json";
export const PROCESS_FILE = "process.json";

export interface PauseInterval {
  /** Epoch ms. */
  from: number;
  to: number;
}

export type FreezeMethod = "freezer" | "signals";
/**
 * `cooperative`: o run vive num processo que hospeda outras coisas (servidor MCP em processo,
 * sessão interativa); não dá para congelá-lo. O laço do próprio run lê o `pause.json` e espera.
 */
export type PauseMethod = FreezeMethod | "cooperative";
export const INTERRUPT_FILE = "interrupt.json";

export interface PauseState {
  paused: boolean;
  /** Epoch ms do início da pausa aberta; `null` sem pausa aberta. */
  since: number | null;
  method: PauseMethod | null;
  /** freezer: unidade systemd; signals: `pgid:<n>` ou `pids:<a,b,…>`. */
  target: string | null;
  /** Caminho do cgroup (sem a raiz `/sys/fs/cgroup`) quando congelado pelo `cgroup.freeze`. */
  cgroup: string | null;
  /** Pausas já encerradas. */
  intervals: PauseInterval[];
}

export function emptyPause(): PauseState {
  return { paused: false, since: null, method: null, target: null, cgroup: null, intervals: [] };
}

function isInterval(v: unknown): v is PauseInterval {
  if (typeof v !== "object" || v === null) return false;
  const r = v as Record<string, unknown>;
  return typeof r.from === "number" && typeof r.to === "number" && r.to >= r.from;
}

/** Estado de pausa do run; arquivo ausente ou ilegível = nunca pausado. */
export function readPause(runDir: string): PauseState {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(readFileSync(join(runDir, PAUSE_FILE), "utf8")) as Record<string, unknown>;
  } catch {
    return emptyPause();
  }
  const method =
    raw.method === "freezer" || raw.method === "signals" || raw.method === "cooperative"
      ? raw.method
      : null;
  return {
    paused: raw.paused === true,
    since: typeof raw.since === "number" ? raw.since : null,
    method,
    target: typeof raw.target === "string" ? raw.target : null,
    cgroup: typeof raw.cgroup === "string" ? raw.cgroup : null,
    intervals: Array.isArray(raw.intervals) ? raw.intervals.filter(isInterval) : [],
  };
}

export function writePause(runDir: string, state: PauseState): void {
  // Atômico: o laço cooperativo do run lê este arquivo enquanto o `hx pause` o reescreve.
  const tmp = join(runDir, `${PAUSE_FILE}.${process.pid}.tmp`);
  writeFileSync(tmp, `${JSON.stringify(state)}\n`, "utf8");
  renameSync(tmp, join(runDir, PAUSE_FILE));
}

/** Pedido de parada ordeira a um run cooperativo (não dá SIGINT no processo que hospeda outros). */
export function requestInterrupt(runDir: string, by: string): void {
  writeFileSync(join(runDir, INTERRUPT_FILE), `${JSON.stringify({ at: Date.now(), by })}\n`);
}

export function interruptRequested(runDir: string): boolean {
  return existsSync(join(runDir, INTERRUPT_FILE));
}

/** Milissegundos pausados no total: pausas fechadas mais a aberta até `now`. */
export function pausedMsOf(state: PauseState, now: number): number {
  let ms = 0;
  for (const i of state.intervals) ms += i.to - i.from;
  if (state.paused && state.since !== null) ms += Math.max(0, now - state.since);
  return ms;
}

/** Chave de cache do arquivo: mtime, tamanho e inode (o `writePause` troca o arquivo por rename). */
export function statKey(path: string): string {
  const st = statSync(path);
  return `${st.mtimeMs}:${st.size}:${st.ino}`;
}

/**
 * Relógio de pausa do run, lido pelo próprio processo do run: milissegundos pausados até agora.
 * Relê o `pause.json` só quando a mtime muda (as checagens de limite rodam a cada iteração).
 */
export function pauseClock(runDir: string, now: () => number = Date.now): () => number {
  const path = join(runDir, PAUSE_FILE);
  let mtime = "";
  let state = emptyPause();
  return () => {
    let m = "";
    try {
      m = statKey(path);
    } catch {
      return 0;
    }
    if (m !== mtime) {
      mtime = m;
      state = readPause(runDir);
    }
    return pausedMsOf(state, now());
  };
}

// ---------- processo do run ----------

/** O que o run grava sobre o próprio processo (`process.json`), para quem pausa ou interrompe. */
export interface RunProcessInfo {
  pid: number;
  /** `starttime` de `/proc/<pid>/stat`: distingue o pid do run de um pid reciclado. */
  procStart?: string;
  /** Scope systemd criado por este run (`hx-run-<pid>-*.scope`); ausente sem cgroup próprio. */
  unit?: string;
  /** Run filho de um run governado: divide o scope do pai, que não pode ser congelado. */
  nested?: boolean;
  /** Run dentro de um processo que hospeda outras coisas: pausa e parada só cooperativas. */
  cooperative?: boolean;
  startedAt?: string;
  mode?: string;
}

export function readProcessInfo(runDir: string): RunProcessInfo | null {
  try {
    const raw = JSON.parse(readFileSync(join(runDir, PROCESS_FILE), "utf8")) as Record<
      string,
      unknown
    >;
    if (typeof raw.pid !== "number" || !Number.isInteger(raw.pid) || raw.pid <= 0) return null;
    const out: RunProcessInfo = { pid: raw.pid };
    if (typeof raw.procStart === "string") out.procStart = raw.procStart;
    if (typeof raw.unit === "string") out.unit = raw.unit;
    if (raw.nested === true) out.nested = true;
    if (raw.cooperative === true) out.cooperative = true;
    if (typeof raw.startedAt === "string") out.startedAt = raw.startedAt;
    if (typeof raw.mode === "string") out.mode = raw.mode;
    return out;
  } catch {
    return null;
  }
}

/** Grava `fields` no `process.json` sem apagar o que outro escritor (o MCP) já pôs ali. */
export function mergeProcessInfo(runDir: string, fields: Partial<RunProcessInfo>): void {
  let cur: Record<string, unknown> = {};
  try {
    cur = JSON.parse(readFileSync(join(runDir, PROCESS_FILE), "utf8")) as Record<string, unknown>;
  } catch {
    cur = {};
  }
  writeFileSync(join(runDir, PROCESS_FILE), `${JSON.stringify({ ...cur, ...fields })}\n`, "utf8");
}

/** Campos 3.. de `/proc/<pid>/stat` (depois do `comm` entre parênteses, que pode ter espaço). */
function statFields(pid: number, procDir: string): string[] | null {
  try {
    const text = readFileSync(join(procDir, String(pid), "stat"), "utf8");
    return text
      .slice(text.lastIndexOf(")") + 2)
      .trim()
      .split(/\s+/);
  } catch {
    return null;
  }
}

/** `starttime` do processo (campo 22 do stat), ou `undefined` sem `/proc`. */
export function procStartOf(pid: number, procDir = "/proc"): string | undefined {
  return statFields(pid, procDir)?.[19];
}

/** Grupo de processos (campo 5 do stat), ou `null` sem `/proc`. */
export function pgidOf(pid: number, procDir = "/proc"): number | null {
  const v = Number(statFields(pid, procDir)?.[2]);
  return Number.isInteger(v) && v > 0 ? v : null;
}

/** Descendentes de `pid` (filhos, netos…) pela tabela `/proc/*\/stat`. */
export function descendantsOf(pid: number, procDir = "/proc"): number[] {
  const children = new Map<number, number[]>();
  let entries: string[] = [];
  try {
    entries = readdirSync(procDir);
  } catch {
    return [];
  }
  for (const e of entries) {
    if (!/^\d+$/.test(e)) continue;
    const ppid = Number(statFields(Number(e), procDir)?.[1]);
    if (!Number.isInteger(ppid)) continue;
    const list = children.get(ppid) ?? [];
    list.push(Number(e));
    children.set(ppid, list);
  }
  const out: number[] = [];
  const queue = [...(children.get(pid) ?? [])];
  while (queue.length) {
    const p = queue.shift() as number;
    if (out.includes(p)) continue;
    out.push(p);
    queue.push(...(children.get(p) ?? []));
  }
  return out;
}

/** Caminho do cgroup v2 de `pid` (`0::/...`), ou `null`. */
export function cgroupOf(pid: number, procDir = "/proc"): string | null {
  try {
    const line = readFileSync(join(procDir, String(pid), "cgroup"), "utf8")
      .split("\n")
      .find((l) => l.startsWith("0::"));
    return line ? line.slice(3).trim() : null;
  } catch {
    return null;
  }
}

// ---------- congelar / descongelar ----------

export interface FreezeDeps {
  /** `systemctl --user freeze|thaw <unit>`; injetável nos testes. */
  exec?: (argv: string[]) => { exitCode: number; stderr: string };
  kill?: (pid: number, signal: NodeJS.Signals) => void;
  procDir?: string;
  sysRoot?: string;
  /** Espera do `frozen 1` no `cgroup.events` (ms). */
  waitMs?: number;
}

function defaultExec(argv: string[]): { exitCode: number; stderr: string } {
  try {
    const p = Bun.spawnSync(argv, { stdout: "ignore", stderr: "pipe", windowsHide: true });
    return { exitCode: p.exitCode ?? -1, stderr: p.stderr.toString() };
  } catch (e) {
    return { exitCode: -1, stderr: String(e) };
  }
}

function cgroupFrozen(sysRoot: string, path: string): boolean | null {
  try {
    const text = readFileSync(join(sysRoot, path, "cgroup.events"), "utf8");
    const m = /^frozen\s+(\d)/m.exec(text);
    return m ? m[1] === "1" : null;
  } catch {
    return null;
  }
}

function waitFrozen(sysRoot: string, path: string, want: boolean, waitMs: number): boolean {
  const deadline = Date.now() + waitMs;
  for (;;) {
    if (cgroupFrozen(sysRoot, path) === want) return true;
    if (Date.now() >= deadline) return false;
    Bun.sleepSync(10);
  }
}

/** Scope próprio do run que pode ser congelado inteiro, ou `null` (vai por sinais). */
export function freezableScope(
  info: RunProcessInfo,
  procDir = "/proc",
): { unit: string; path: string } | null {
  if (info.nested) return null;
  const path = cgroupOf(info.pid, procDir);
  if (!path) return null;
  const unit = path.split("/").pop() ?? "";
  // Só o scope criado por ESTE processo: `hx-run-<pid>-<hash>.scope` (resources.ts enterScope).
  if (!new RegExp(`^hx-run-${info.pid}-[^/]+\\.scope$`).test(unit)) return null;
  if (info.unit && info.unit !== unit) return null;
  return { unit, path };
}

export type FreezeResult =
  | { ok: true; method: FreezeMethod; target: string; cgroup: string | null }
  | { ok: false; error: string };

/** Congela o processo do run e tudo o que ele lançou. */
export function freezeRun(info: RunProcessInfo, deps: FreezeDeps = {}): FreezeResult {
  const procDir = deps.procDir ?? "/proc";
  const sysRoot = deps.sysRoot ?? "/sys/fs/cgroup";
  const exec = deps.exec ?? defaultExec;
  const kill = deps.kill ?? ((pid, sig) => process.kill(pid, sig));
  const waitMs = deps.waitMs ?? 2000;
  const scope = freezableScope(info, procDir);
  if (scope) {
    const viaSystemd =
      exec(["systemctl", "--user", "freeze", scope.unit]).exitCode === 0 &&
      waitFrozen(sysRoot, scope.path, true, waitMs);
    if (viaSystemd) return { ok: true, method: "freezer", target: scope.unit, cgroup: null };
    try {
      writeFileSync(join(sysRoot, scope.path, "cgroup.freeze"), "1");
      if (waitFrozen(sysRoot, scope.path, true, waitMs)) {
        return { ok: true, method: "freezer", target: scope.unit, cgroup: scope.path };
      }
      writeFileSync(join(sysRoot, scope.path, "cgroup.freeze"), "0");
    } catch {
      // sem permissão no cgroup: cai para os sinais
    }
  }
  if (process.platform === "win32") {
    return { ok: false, error: "pausar um run não é suportado no Windows" };
  }
  try {
    // Líder do próprio grupo (run destacado pelo MCP, sessão nova): o grupo inteiro de uma vez.
    // Grupo alheio (terminal, run pai) nunca: levaria o pai junto. Depois, a árvore do run de cima
    // para baixo até estabilizar (um processo parado não lança outro): filhos que abriram grupo
    // próprio (runners, comandos com timeout) também param.
    const pgid = pgidOf(info.pid, procDir);
    const leader = pgid === info.pid || (pgid === null && !existsSync(join(procDir, "self")));
    kill(leader ? -info.pid : info.pid, "SIGSTOP");
    const stopped: number[] = [info.pid];
    for (let round = 0; round < 5; round++) {
      const fresh = descendantsOf(info.pid, procDir).filter((p) => !stopped.includes(p));
      if (!fresh.length) break;
      for (const p of fresh) {
        try {
          kill(p, "SIGSTOP");
          stopped.push(p);
        } catch {
          // terminou entre a leitura e o sinal
        }
      }
    }
    const target = `${leader ? `pgid:${info.pid};` : ""}pids:${stopped.join(",")}`;
    return { ok: true, method: "signals", target, cgroup: null };
  } catch (e) {
    return { ok: false, error: `não consegui parar o processo ${info.pid}: ${String(e)}` };
  }
}

/** Descongela pelo mesmo caminho que congelou (o registrado no `pause.json`). */
export function thawRun(
  state: PauseState,
  info: RunProcessInfo | null,
  deps: FreezeDeps = {},
): { ok: true } | { ok: false; error: string } {
  const sysRoot = deps.sysRoot ?? "/sys/fs/cgroup";
  const procDir = deps.procDir ?? "/proc";
  const exec = deps.exec ?? defaultExec;
  const kill = deps.kill ?? ((pid, sig) => process.kill(pid, sig));
  const target = state.target ?? "";
  if (state.method === "freezer") {
    if (state.cgroup) {
      try {
        writeFileSync(join(sysRoot, state.cgroup, "cgroup.freeze"), "0");
        return { ok: true };
      } catch (e) {
        return { ok: false, error: `não consegui descongelar ${state.cgroup}: ${String(e)}` };
      }
    }
    const r = exec(["systemctl", "--user", "thaw", target]);
    if (r.exitCode === 0) return { ok: true };
    // O systemd recusou: tenta o arquivo do cgroup do processo.
    const path = info ? cgroupOf(info.pid, procDir) : null;
    if (path) {
      try {
        writeFileSync(join(sysRoot, path, "cgroup.freeze"), "0");
        return { ok: true };
      } catch {
        // segue para o erro
      }
    }
    return { ok: false, error: `systemctl --user thaw ${target}: ${r.stderr.trim()}` };
  }
  if (state.method === "signals") {
    const parts = new Map(
      target.split(";").map((t) => [t.slice(0, t.indexOf(":")), t.slice(t.indexOf(":") + 1)]),
    );
    const pids = (parts.get("pids") ?? "")
      .split(",")
      .map(Number)
      .filter((p) => Number.isInteger(p) && p > 0);
    const pgid = Number(parts.get("pgid"));
    let errors = 0;
    // Filhos primeiro, o run por último: ele volta com a árvore já andando.
    const all = [...(info ? descendantsOf(info.pid, procDir) : []), ...pids.reverse()];
    for (const p of [...new Set(all)]) {
      try {
        kill(p, "SIGCONT");
      } catch {
        errors += 1; // já terminou
      }
    }
    if (Number.isInteger(pgid) && pgid > 0) {
      try {
        kill(-pgid, "SIGCONT");
      } catch {
        errors += 1;
      }
    }
    return errors > 0 && errors >= all.length + (pgid > 0 ? 1 : 0)
      ? { ok: false, error: "SIGCONT não alcançou nenhum processo do run" }
      : { ok: true };
  }
  if (state.method === "cooperative") return { ok: true }; // o laço do run lê o pause.json
  return { ok: false, error: "pause.json sem método de congelamento" };
}
