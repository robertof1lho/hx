// decisão: ADR-0040 (metadados da sessão do Claude Code nos runs do hx)
// Sessão do Claude Code (CC) que começou um run do hx pelas ferramentas MCP. O servidor MCP não
// recebe o id da sessão; quem o vê são a statusline e os hooks do CC. Então:
//   - `hx cc statusline` grava um retrato da sessão em `$HX_HOME/cc-sessions/<sessionId>.json`
//     (`recordStatusline`), com uma série curta de custo e tokens;
//   - `hx cc hook` atualiza o retrato no SessionStart/SessionEnd e, no PostToolUse de
//     `hx_start`/`hx__<workflow>`, liga o run à sessão (`linkRunFromHook`): `cc-session.json` na
//     pasta do run e uma linha `cc_session` no registro central (run-index.ts);
//   - o fim do run grava o retrato daquele momento (`attachCcSession`), e quem lê o run
//     (`readCcSessionBlock`: hx_status, hx_report, hx_inspect, observatório) tem o antes e o depois.
// Só metadados: nada de prompt nem de conteúdo do transcrito (o caminho do transcrito, sim). O
// formato do transcrito JSONL é interno do CC e não é lido. Tudo aqui é melhor esforço: nunca lança.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import type { EventLog } from "../kernel/events.ts";
import { appendRunIndexCcSession, readRunIndex } from "./run-index.ts";

/** Teto da série de custo/tokens do retrato (pontos mais antigos saem). */
export const SERIES_MAX = 200;
/** Arquivo da ligação run ↔ sessão, na pasta do run. */
export const CC_SESSION_FILE = "cc-session.json";

const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const END_KINDS = new Set(["run_end", "agentic_run_end", "workflow_end", "session_end"]);

export interface CcSeriesPoint {
  /** ISO. */
  t: string;
  usd: number;
  inTokens: number;
  outTokens: number;
  durationMs: number;
  apiDurationMs: number;
}

export interface CcSnapshot {
  v: 1;
  sessionId: string;
  sessionName: string | null;
  /** Só o caminho; o conteúdo nunca é lido. */
  transcriptPath: string | null;
  cwd: string | null;
  projectDir: string | null;
  version: string | null;
  model: { id: string | null; displayName: string | null };
  effort: string | null;
  thinking: boolean | null;
  permissionMode: string | null;
  cost: {
    totalUsd: number;
    totalDurationMs: number;
    totalApiDurationMs: number;
    linesAdded: number;
    linesRemoved: number;
  };
  tokens: {
    totalInput: number;
    totalOutput: number;
    /** `context_window.current_usage.*` da última resposta. */
    currentInput: number;
    currentOutput: number;
    cacheRead: number;
    cacheCreation: number;
    contextWindowSize: number | null;
    usedPercentage: number | null;
  };
  /** Escalares de `prompt_cache.*` (o CC não fixa o formato). */
  promptCache: Record<string, unknown> | null;
  /** Escalares de `rate_limits.*` (até dois níveis). */
  rateLimits: Record<string, unknown> | null;
  firstSeenAt: string;
  lastSeenAt: string;
  updatedAt: string;
  startedAt: string | null;
  endedAt: string | null;
  endReason: string | null;
  series: CcSeriesPoint[];
}

/** O retrato num instante: o que entra no `atLink`/`atEnd` de um run. */
export interface CcPoint {
  at: string;
  costUsd: number;
  durationMs: number;
  apiDurationMs: number;
  inTokens: number;
  outTokens: number;
  model: string | null;
  effort: string | null;
}

/** `<runDir>/cc-session.json`. */
export interface CcRunLink {
  v: 1;
  sessionId: string;
  toolUseId: string | null;
  toolName: string | null;
  linkedAt: string;
  atLink: CcPoint | null;
  atEnd?: CcPoint | null;
}

/** O bloco `ccSession` que o report, o inspect, o MCP e o observatório mostram. */
export interface CcSessionBlock {
  sessionId: string;
  sessionName: string | null;
  toolUseId: string | null;
  linkedAt: string;
  model: string | null;
  effort: string | null;
  version: string | null;
  permissionMode: string | null;
  /** Custo total da sessão agora (último retrato). */
  sessionCostUsd: number | null;
  atLink: CcPoint | null;
  atEnd: CcPoint | null;
  /** O run ainda roda: `atEnd` é o retrato mais recente, não o do fim. */
  live: boolean;
  /** Custo do CC durante o run (`atEnd − atLink`); null sem os dois. */
  deltaUsd: number | null;
  deltaDurationMs: number | null;
}

type Rec = Record<string, unknown>;

const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const numOrNull = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;
const obj = (v: unknown): Rec => (isRec(v) ? v : {});

export function isSessionId(id: unknown): id is string {
  return typeof id === "string" && SESSION_ID_RE.test(id);
}

export function ccSessionsDir(home: string): string {
  return join(home, "cc-sessions");
}

export function snapshotPath(home: string, sessionId: string): string {
  return join(ccSessionsDir(home), `${sessionId}.json`);
}

function parseJson(text: string): Rec | null {
  try {
    const v: unknown = JSON.parse(text);
    return isRec(v) ? v : null;
  } catch {
    return null;
  }
}

function readJsonFile(path: string): Rec | null {
  try {
    return parseJson(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

/** Escrita atômica (arquivo temporário + rename): leitor nunca vê JSON pela metade. */
function writeAtomic(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  renameSync(tmp, path);
}

/** Só escalares (string curta, número, booleano), até `depth` níveis: nada de texto livre longo. */
function scalars(v: unknown, depth = 2): Record<string, unknown> | null {
  if (!isRec(v)) return null;
  const out: Rec = {};
  for (const [k, x] of Object.entries(v)) {
    if (typeof x === "number" && Number.isFinite(x)) out[k] = x;
    else if (typeof x === "boolean") out[k] = x;
    else if (typeof x === "string" && x.length <= 64) out[k] = x;
    else if (depth > 1 && isRec(x)) {
      const inner = scalars(x, depth - 1);
      if (inner && Object.keys(inner).length) out[k] = inner;
    }
  }
  return Object.keys(out).length ? out : null;
}

export function readSnapshot(home: string, sessionId: string): CcSnapshot | null {
  if (!isSessionId(sessionId)) return null;
  const r = readJsonFile(snapshotPath(home, sessionId));
  return r && r.v === 1 && r.sessionId === sessionId ? (r as unknown as CcSnapshot) : null;
}

function emptySnapshot(sessionId: string, at: string): CcSnapshot {
  return {
    v: 1,
    sessionId,
    sessionName: null,
    transcriptPath: null,
    cwd: null,
    projectDir: null,
    version: null,
    model: { id: null, displayName: null },
    effort: null,
    thinking: null,
    permissionMode: null,
    cost: {
      totalUsd: 0,
      totalDurationMs: 0,
      totalApiDurationMs: 0,
      linesAdded: 0,
      linesRemoved: 0,
    },
    tokens: {
      totalInput: 0,
      totalOutput: 0,
      currentInput: 0,
      currentOutput: 0,
      cacheRead: 0,
      cacheCreation: 0,
      contextWindowSize: null,
      usedPercentage: null,
    },
    promptCache: null,
    rateLimits: null,
    firstSeenAt: at,
    lastSeenAt: at,
    updatedAt: at,
    startedAt: null,
    endedAt: null,
    endReason: null,
    series: [],
  };
}

/** Campo `effort` do CC: `{level}` no JSON atual; texto solto também vale. */
function effortOf(v: unknown): string | null {
  return str(v) ?? str(obj(v).level);
}

/**
 * Aplica o JSON da statusline ao retrato (cria se faltar) e grava. Devolve o retrato, ou null
 * quando o JSON não tem um `session_id` válido. Lança só em falha de disco (o chamador engole).
 */
export function recordStatusline(
  home: string,
  input: Rec,
  now: Date = new Date(),
): CcSnapshot | null {
  const id = input.session_id;
  if (!isSessionId(id)) return null;
  const at = now.toISOString();
  const s = readSnapshot(home, id) ?? emptySnapshot(id, at);
  const model = obj(input.model);
  const cost = obj(input.cost);
  const cw = obj(input.context_window);
  const cur = obj(cw.current_usage);
  const ws = obj(input.workspace);
  s.sessionName = str(input.session_name) ?? s.sessionName;
  s.transcriptPath = str(input.transcript_path) ?? s.transcriptPath;
  s.cwd = str(input.cwd) ?? str(ws.current_dir) ?? s.cwd;
  s.projectDir = str(ws.project_dir) ?? s.projectDir;
  s.version = str(input.version) ?? s.version;
  s.model = {
    id: str(model.id) ?? s.model.id,
    displayName: str(model.display_name) ?? s.model.displayName,
  };
  s.effort = effortOf(input.effort) ?? s.effort;
  const thinking = obj(input.thinking).enabled;
  if (typeof thinking === "boolean") s.thinking = thinking;
  s.permissionMode = str(input.permission_mode) ?? s.permissionMode;
  s.cost = {
    totalUsd: num(cost.total_cost_usd),
    totalDurationMs: num(cost.total_duration_ms),
    totalApiDurationMs: num(cost.total_api_duration_ms),
    linesAdded: num(cost.total_lines_added),
    linesRemoved: num(cost.total_lines_removed),
  };
  s.tokens = {
    totalInput: num(cw.total_input_tokens),
    totalOutput: num(cw.total_output_tokens),
    currentInput: num(cur.input_tokens),
    currentOutput: num(cur.output_tokens),
    cacheRead: num(cur.cache_read_input_tokens),
    cacheCreation: num(cur.cache_creation_input_tokens),
    contextWindowSize: numOrNull(cw.context_window_size) ?? s.tokens.contextWindowSize,
    usedPercentage: numOrNull(cw.used_percentage),
  };
  s.promptCache = scalars(input.prompt_cache) ?? s.promptCache;
  s.rateLimits = scalars(input.rate_limits) ?? s.rateLimits;
  s.lastSeenAt = at;
  s.updatedAt = at;
  const point: CcSeriesPoint = {
    t: at,
    usd: s.cost.totalUsd,
    inTokens: s.tokens.totalInput,
    outTokens: s.tokens.totalOutput,
    durationMs: s.cost.totalDurationMs,
    apiDurationMs: s.cost.totalApiDurationMs,
  };
  // A statusline roda a cada poucos segundos: ponto novo só quando custo ou tokens mudaram.
  const last = s.series.at(-1);
  if (
    !last ||
    last.usd !== point.usd ||
    last.inTokens !== point.inTokens ||
    last.outTokens !== point.outTokens
  )
    s.series.push(point);
  if (s.series.length > SERIES_MAX) s.series = s.series.slice(-SERIES_MAX);
  writeAtomic(snapshotPath(home, id), s);
  return s;
}

/** O retrato reduzido a um instante. */
export function pointOf(s: CcSnapshot): CcPoint {
  return {
    at: s.updatedAt,
    costUsd: s.cost.totalUsd,
    durationMs: s.cost.totalDurationMs,
    apiDurationMs: s.cost.totalApiDurationMs,
    inTokens: s.tokens.totalInput,
    outTokens: s.tokens.totalOutput,
    model: s.model.id,
    effort: s.effort,
  };
}

// ---------- hooks ----------

/** Ferramenta MCP do hx que começa um run: `mcp__<servidor>__hx_start` ou `…__hx__<workflow>`. */
export function isRunStartingTool(name: unknown): name is string {
  if (typeof name !== "string" || !name.startsWith("mcp__")) return false;
  const rest = name.slice("mcp__".length);
  const cut = rest.indexOf("__");
  if (cut <= 0) return false;
  const tool = rest.slice(cut + 2);
  return tool === "hx_start" || /^hx__[A-Za-z0-9_-]+$/.test(tool);
}

export interface RunRef {
  runId: string;
  runDir: string | null;
}

/**
 * Acha o run no resultado da ferramenta (o `tool_response` do PostToolUse): objeto com
 * `runId`/`runDir`, o `content[].text` em JSON do MCP, ou texto. `ok: false` não liga nada.
 */
export function findRunRef(value: unknown, depth = 0): RunRef | null {
  if (depth > 6 || value === null || value === undefined) return null;
  if (typeof value === "string") {
    const t = value.trim();
    if (t.startsWith("{") || t.startsWith("[")) {
      try {
        return findRunRef(JSON.parse(t), depth + 1);
      } catch {
        // cai na busca por texto
      }
    }
    const m = /"runId"\s*:\s*"([^"]+)"/.exec(t);
    return m?.[1] && RUN_ID_RE.test(m[1]) ? { runId: m[1], runDir: null } : null;
  }
  if (Array.isArray(value)) {
    for (const x of value) {
      const r = findRunRef(x, depth + 1);
      if (r) return r;
    }
    return null;
  }
  if (!isRec(value)) return null;
  if (value.ok === false || value.isError === true) return null;
  const runDir = str(value.runDir);
  const runId = str(value.runId) ?? (runDir ? basename(runDir) : null);
  if (runId && RUN_ID_RE.test(runId)) {
    return { runId, runDir: runDir && basename(runDir) === runId ? runDir : null };
  }
  for (const k of ["structuredContent", "content", "result", "text", "output"]) {
    const r = findRunRef(value[k], depth + 1);
    if (r) return r;
  }
  return null;
}

/** `…/.ai/runs/<runId>` existente; senão null. */
function validRunDir(dir: string | null, runId: string): string | null {
  if (!dir) return null;
  if (basename(dir) !== runId || basename(dirname(dir)) !== "runs") return null;
  if (basename(dirname(dirname(dir))) !== ".ai") return null;
  try {
    return statSync(dir).isDirectory() ? dir : null;
  } catch {
    return null;
  }
}

function resolveRunDir(home: string, ref: RunRef, toolInput: Rec): string | null {
  const projectDir = str(toolInput.project_dir);
  return (
    validRunDir(ref.runDir, ref.runId) ??
    (projectDir ? validRunDir(join(projectDir, ".ai", "runs", ref.runId), ref.runId) : null) ??
    validRunDir(
      readRunIndex(home, { includeForgotten: true }).find((r) => r.runId === ref.runId)?.runDir ??
        null,
      ref.runId,
    )
  );
}

function runEnded(runDir: string): boolean {
  return existsSync(join(runDir, "report.json"));
}

export interface HookOutcome {
  /** O que o hook fez, para teste e diagnóstico (nunca impresso ao CC). */
  action: "ignored" | "snapshot" | "linked";
  runId?: string;
  runDir?: string;
}

/**
 * `hx cc hook`: SessionStart/SessionEnd atualizam o retrato; PostToolUse de uma ferramenta do hx
 * que começa run liga o run à sessão. Lança só em falha de disco (o chamador engole).
 */
export function recordHook(home: string, input: Rec, now: Date = new Date()): HookOutcome {
  const id = input.session_id;
  if (!isSessionId(id)) return { action: "ignored" };
  const at = now.toISOString();
  const event = str(input.hook_event_name);
  if (event === "PostToolUse") {
    if (!isRunStartingTool(input.tool_name)) return { action: "ignored" };
    return linkRun(home, id, input, now);
  }
  if (event !== "SessionStart" && event !== "SessionEnd") return { action: "ignored" };
  const s = readSnapshot(home, id) ?? emptySnapshot(id, at);
  s.transcriptPath = str(input.transcript_path) ?? s.transcriptPath;
  s.cwd = str(input.cwd) ?? s.cwd;
  s.permissionMode = str(input.permission_mode) ?? s.permissionMode;
  s.effort = effortOf(input.effort) ?? s.effort;
  if (event === "SessionStart") {
    s.startedAt = at;
    s.endedAt = null;
    s.endReason = null;
    const model = input.model;
    s.model = {
      id: str(model) ?? str(obj(model).id) ?? s.model.id,
      displayName: str(obj(model).display_name) ?? s.model.displayName,
    };
  } else {
    s.endedAt = at;
    s.endReason = str(input.reason);
  }
  s.lastSeenAt = at;
  s.updatedAt = at;
  writeAtomic(snapshotPath(home, id), s);
  return { action: "snapshot" };
}

function linkRun(home: string, sessionId: string, input: Rec, now: Date): HookOutcome {
  const ref = findRunRef(input.tool_response ?? input.tool_result ?? input.toolResponse);
  if (!ref) return { action: "ignored" };
  const runDir = resolveRunDir(home, ref, obj(input.tool_input));
  if (!runDir) return { action: "ignored" };
  const snap = readSnapshot(home, sessionId);
  const atLink = snap ? pointOf(snap) : null;
  const linkedAt = now.toISOString();
  const link: CcRunLink = {
    v: 1,
    sessionId,
    toolUseId: str(input.tool_use_id),
    toolName: str(input.tool_name),
    linkedAt,
    atLink,
    // Run síncrono (`hx__<workflow>`): já acabou quando o PostToolUse chega.
    ...(runEnded(runDir) ? { atEnd: atLink } : {}),
  };
  writeAtomic(join(runDir, CC_SESSION_FILE), link);
  appendRunIndexCcSession(home, {
    runId: ref.runId,
    runDir,
    sessionId,
    toolUseId: link.toolUseId,
    linkedAt,
  });
  return { action: "linked", runId: ref.runId, runDir };
}

// ---------- leitura ----------

export function readRunLink(runDir: string): CcRunLink | null {
  const r = readJsonFile(join(runDir, CC_SESSION_FILE));
  return r && r.v === 1 && isSessionId(r.sessionId) ? (r as unknown as CcRunLink) : null;
}

/** Ponto da série no instante `atMs` (o último antes dele), com modelo/effort do retrato. */
function pointAt(s: CcSnapshot, atMs: number): CcPoint | null {
  let hit: CcSeriesPoint | undefined;
  for (const p of s.series) {
    if (Date.parse(p.t) <= atMs) hit = p;
  }
  if (!hit) return null;
  return {
    at: hit.t,
    costUsd: hit.usd,
    durationMs: hit.durationMs,
    apiDurationMs: hit.apiDurationMs,
    inTokens: hit.inTokens,
    outTokens: hit.outTokens,
    model: s.model.id,
    effort: s.effort,
  };
}

/** Fim do run em ms, pelo mtime do report.json; null se ainda roda. */
function endMs(runDir: string): number | null {
  try {
    return statSync(join(runDir, "report.json")).mtimeMs;
  } catch {
    return null;
  }
}

/** O bloco `ccSession` do run, ou null sem ligação. Nunca lança. */
export function readCcSessionBlock(runDir: string, home: string): CcSessionBlock | null {
  try {
    const link = readRunLink(runDir);
    if (!link) return null;
    const snap = readSnapshot(home, link.sessionId);
    const ended = endMs(runDir);
    let atEnd: CcPoint | null = link.atEnd ?? null;
    let live = false;
    if (link.atEnd === undefined && snap) {
      if (ended === null) {
        atEnd = pointOf(snap);
        live = true;
      } else atEnd = pointAt(snap, ended) ?? null;
    }
    const atLink = link.atLink ?? null;
    return {
      sessionId: link.sessionId,
      sessionName: snap?.sessionName ?? null,
      toolUseId: link.toolUseId ?? null,
      linkedAt: link.linkedAt,
      model: snap?.model.id ?? atLink?.model ?? null,
      effort: snap?.effort ?? atLink?.effort ?? null,
      version: snap?.version ?? null,
      permissionMode: snap?.permissionMode ?? null,
      sessionCostUsd: snap ? snap.cost.totalUsd : null,
      atLink,
      atEnd,
      live,
      deltaUsd: atLink && atEnd ? round6(Math.max(0, atEnd.costUsd - atLink.costUsd)) : null,
      deltaDurationMs: atLink && atEnd ? Math.max(0, atEnd.durationMs - atLink.durationMs) : null,
    };
  } catch {
    return null;
  }
}

const round6 = (x: number): number => Math.round(x * 1e6) / 1e6;

/** Grava o retrato do fim do run em `cc-session.json` (se o run foi ligado a uma sessão). */
export function finalizeCcSession(runDir: string, home: string, now: Date = new Date()): void {
  try {
    const link = readRunLink(runDir);
    if (!link || link.atEnd !== undefined) return;
    const snap = readSnapshot(home, link.sessionId);
    const atEnd = snap ? { ...pointOf(snap), at: now.toISOString() } : null;
    writeAtomic(join(runDir, CC_SESSION_FILE), { ...link, atEnd });
  } catch {
    // melhor esforço: o leitor deduz o fim pela série
  }
}

/** No fim do run (evento de fim), grava o retrato da sessão do CC que o começou. */
export function attachCcSession(log: EventLog, opts: { home: string }): () => void {
  let done = false;
  return log.subscribe((rec) => {
    if (done || !END_KINDS.has(String(rec.kind))) return;
    done = true;
    finalizeCcSession(log.runDir, opts.home);
  });
}

/** Retratos gravados (para listagens), mais recente primeiro. */
export function listSnapshots(home: string): CcSnapshot[] {
  let names: string[];
  try {
    names = readdirSync(ccSessionsDir(home)).filter((n) => n.endsWith(".json"));
  } catch {
    return [];
  }
  const out: CcSnapshot[] = [];
  for (const n of names) {
    const s = readSnapshot(home, n.slice(0, -".json".length));
    if (s) out.push(s);
  }
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** Linha curta da statusline quando o operador não tem uma própria: modelo · effort · custo. */
export function fallbackStatusLine(input: Rec): string {
  const model = obj(input.model);
  const name = str(model.display_name) ?? str(model.id) ?? "Claude";
  const effort = effortOf(input.effort);
  const usd = num(obj(input.cost).total_cost_usd);
  return [`hx · ${name}`, effort, `US$ ${usd.toFixed(2)}`].filter(Boolean).join(" · ");
}

/** JSON de objeto do stdin, ou null. */
export function parseHookJson(text: string): Rec | null {
  return parseJson(text);
}
