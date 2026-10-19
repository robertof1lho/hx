// decisão: ADR-0045 (emenda à ADR-0040: statusline do usuário só com consentimento)
// Com o "sim" da pessoa (hx setup ou `hx cc user-statusline`), o `statusLine` de
// `~/.claude/settings.json` passa a ser `hx cc statusline`: o original fica guardado em
// `$HX_HOME/cc/statusline.json` e continua sendo impresso, e o hx acrescenta uma linha por run
// ativo do projeto da sessão. `--remove` devolve o original. Sem esse estado gravado, nada muda.
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { insideRoot, readRunIndex } from "../observability/run-index.ts";

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const OWN_STATUSLINE = /\bcc\s+statusline\b/;

/** Run sem evento há mais que isto é tratado como morto (sem `report.json`, mas parado). */
const ACTIVE_WINDOW_MS = 20 * 60_000;
/** Sem evento há mais que isto: o run aparece como parado (⏸). */
const IDLE_MS = 3 * 60_000;
/** Do `events.jsonl` só se lê a cauda: a statusline roda a cada poucos segundos. */
const TAIL_BYTES = 2 * 1024 * 1024;
const MAX_RUNS = 3;

export interface SavedStatusline {
  /** O `statusLine` que o usuário tinha (null = nenhum). */
  original: Rec | null;
  installedAt: string;
}

export function statePath(home: string): string {
  return join(home, "cc", "statusline.json");
}

export function savedStatusline(home: string): SavedStatusline | null {
  try {
    const v: unknown = JSON.parse(readFileSync(statePath(home), "utf8"));
    if (!isRec(v)) return null;
    return {
      original: isRec(v.original) ? v.original : null,
      installedAt: String(v.installedAt ?? ""),
    };
  } catch {
    return null;
  }
}

/** O comando original guardado, para a statusline do hx chamar. */
export function savedUserCommand(home: string): string | null {
  const o = savedStatusline(home)?.original;
  return o && o.type === "command" && typeof o.command === "string" && o.command.trim()
    ? o.command
    : null;
}

function readSettings(path: string): Rec | null | "invalid" {
  if (!existsSync(path)) return null;
  try {
    const v: unknown = JSON.parse(readFileSync(path, "utf8"));
    return isRec(v) ? v : "invalid";
  } catch {
    return "invalid";
  }
}

export type UserStatuslineResult =
  | { status: "installed" | "unchanged" | "removed" | "absent"; path: string }
  | { status: "invalid"; path: string };

/** Aponta o `statusLine` do usuário para o hx, guardando o original e um backup do arquivo. */
export function installUserStatusline(
  settingsPath: string,
  home: string,
  command: string,
  now: Date = new Date(),
): UserStatuslineResult {
  const doc = readSettings(settingsPath);
  if (doc === "invalid") return { status: "invalid", path: settingsPath };
  const settings: Rec = doc ?? {};
  const prev = isRec(settings.statusLine) ? settings.statusLine : null;
  const prevCommand = prev && typeof prev.command === "string" ? prev.command : "";
  if (OWN_STATUSLINE.test(prevCommand) && savedStatusline(home))
    return { status: "unchanged", path: settingsPath };
  if (doc) writeFileSync(`${settingsPath}.hx-bak`, readFileSync(settingsPath));
  if (!OWN_STATUSLINE.test(prevCommand)) {
    mkdirSync(join(home, "cc"), { recursive: true });
    const saved: SavedStatusline = { original: prev, installedAt: now.toISOString() };
    writeFileSync(statePath(home), `${JSON.stringify(saved, null, 2)}\n`);
  }
  settings.statusLine = {
    type: "command",
    command,
    padding: typeof prev?.padding === "number" ? prev.padding : 0,
    refreshInterval: typeof prev?.refreshInterval === "number" ? prev.refreshInterval : 5,
  };
  mkdirSync(join(settingsPath, ".."), { recursive: true });
  writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`);
  return { status: "installed", path: settingsPath };
}

/** Devolve o `statusLine` original (ou tira o do hx, quando não havia nenhum). */
export function removeUserStatusline(settingsPath: string, home: string): UserStatuslineResult {
  const saved = savedStatusline(home);
  const doc = readSettings(settingsPath);
  if (doc === "invalid") return { status: "invalid", path: settingsPath };
  const settings: Rec = doc ?? {};
  const cur = isRec(settings.statusLine) ? settings.statusLine : null;
  const ours = cur && typeof cur.command === "string" && OWN_STATUSLINE.test(cur.command);
  if (!ours) {
    rmSync(statePath(home), { force: true });
    return { status: "absent", path: settingsPath };
  }
  if (saved?.original) settings.statusLine = saved.original;
  else Reflect.deleteProperty(settings, "statusLine");
  writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`);
  rmSync(statePath(home), { force: true });
  return { status: "removed", path: settingsPath };
}

/** A raiz do projeto de uma pasta: um worktree em `.claude/worktrees/` conta como o checkout. */
export function projectBase(cwd: string): string {
  const i = cwd.indexOf("/.claude/worktrees/");
  return i >= 0 ? cwd.slice(0, i) : cwd;
}

/** Os últimos `TAIL_BYTES` do arquivo (a 1ª linha, cortada no meio, o parse descarta). */
function tail(path: string): string {
  const size = statSync(path).size;
  if (size <= TAIL_BYTES) return readFileSync(path, "utf8");
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.alloc(TAIL_BYTES);
    const n = readSync(fd, buf, 0, TAIL_BYTES, size - TAIL_BYTES);
    return buf.subarray(0, n).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

interface RunSnapshot {
  label: string;
  phase: string;
  agent: string;
  usd: number;
  startedMs: number;
  lastMs: number;
}

function snapshot(runDir: string, label: string, fallbackStart: number): RunSnapshot | null {
  const events = join(runDir, "events.jsonl");
  if (!existsSync(events) || existsSync(join(runDir, "report.json"))) return null;
  const lastMs = statSync(events).mtimeMs;
  let phase = "";
  let agent = "";
  let usd = 0;
  let startedMs = fallbackStart;
  for (const line of tail(events).split("\n")) {
    if (!line.startsWith("{")) continue;
    let e: Rec;
    try {
      e = JSON.parse(line) as Rec;
    } catch {
      continue;
    }
    if (typeof e.ts === "number" && !startedMs) startedMs = e.ts * 1000;
    if (e.kind === "llm_call" && typeof e.usd === "number") usd += e.usd;
    if ((e.kind === "agent_start" || e.kind === "llm_call") && typeof e.agent === "string")
      agent = e.agent;
    if (typeof e.phase === "string" && e.phase) phase = e.phase;
    if (e.kind === "phase_done" && typeof e.next === "string") phase = e.next;
  }
  try {
    const st: unknown = JSON.parse(readFileSync(join(runDir, "state.json"), "utf8"));
    if (isRec(st) && typeof st.phase === "string" && st.phase) phase = st.phase;
  } catch {
    // run agêntico ou ainda sem checkpoint: fica a fase vista nos eventos
  }
  return { label, phase, agent, usd, startedMs, lastMs };
}

function duration(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000));
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}`;
}

/** Uma linha por run ativo (sem `report.json`, com evento nos últimos 20 min) do projeto. */
export function runLines(home: string, cwd: string, now: Date = new Date()): string[] {
  if (!cwd) return [];
  const base = projectBase(cwd);
  const out: string[] = [];
  for (const run of readRunIndex(home)) {
    if (out.length >= MAX_RUNS) break;
    if (run.endedAt || !insideRoot(run.projectRoot, base)) continue;
    const label = (run.name || run.task || run.runId).slice(0, 40);
    const snap = snapshot(run.runDir, label, Date.parse(run.startedAt) || 0);
    if (!snap || now.getTime() - snap.lastMs > ACTIVE_WINDOW_MS) continue;
    const parts = [`hx ▶ ${snap.label}`];
    if (snap.phase) parts.push(snap.agent ? `${snap.phase} (${snap.agent})` : snap.phase);
    else if (snap.agent) parts.push(snap.agent);
    parts.push(`US$ ${snap.usd.toFixed(2)}`);
    if (snap.startedMs) parts.push(duration(now.getTime() - snap.startedMs));
    if (now.getTime() - snap.lastMs > IDLE_MS) parts.push("⏸ parado");
    out.push(parts.join(" · "));
  }
  return out;
}
