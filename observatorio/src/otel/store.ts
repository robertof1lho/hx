// Contadores agregados por sessão e modelo do OTel do Claude Code: `$HX_HOME/cc-otel/<sessionId>.json`
// (ADR-0040 do hx, emenda de 2026-10-09). Só números: nenhum prompt, ferramenta ou texto livre.
// Temporalidade: `delta` soma o valor; `cumulative` soma só o que passou do último valor visto da
// mesma série (e recomeça quando a série reinicia: outro `startTimeUnixNano` ou valor menor).
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type ApiRequestEvent, type MetricSample, type QuerySource, SESSION_ID_RE } from "./parse.ts";

export const MAX_ROWS = 200;
export const MAX_CURSORS = 800;

export interface OtelRow {
  model: string;
  querySource: QuerySource;
  effort: string | null;
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
  usd: number;
  /** Só nas linhas de eventos `api_request`. */
  requests?: number;
}

export interface OtelFile {
  v: 1;
  sessionId: string;
  updatedAt: string;
  /** Das métricas `token.usage`/`cost.usage` (fonte preferida). */
  rows: Record<string, OtelRow>;
  /** Dos eventos `api_request` (reserva quando as métricas não chegam). */
  events: Record<string, OtelRow>;
  /** Último valor cumulativo visto por série. */
  cursors: Record<string, { start: string; value: number }>;
}

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);

export function otelDir(home: string): string {
  return join(home, "cc-otel");
}

const emptyFile = (sessionId: string): OtelFile => ({ v: 1, sessionId, updatedAt: "", rows: {}, events: {}, cursors: {} });

export function readOtel(home: string, sessionId: string): OtelFile | null {
  if (!SESSION_ID_RE.test(sessionId)) return null;
  try {
    const v: unknown = JSON.parse(readFileSync(join(otelDir(home), `${sessionId}.json`), "utf8"));
    if (!isRec(v) || v.sessionId !== sessionId || !isRec(v.rows)) return null;
    return {
      v: 1,
      sessionId,
      updatedAt: typeof v.updatedAt === "string" ? v.updatedAt : "",
      rows: v.rows as Record<string, OtelRow>,
      events: isRec(v.events) ? (v.events as Record<string, OtelRow>) : {},
      cursors: isRec(v.cursors) ? (v.cursors as OtelFile["cursors"]) : {},
    };
  } catch {
    return null;
  }
}

function writeAtomic(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value));
  renameSync(tmp, path);
}

const key = (model: string, qs: string, effort: string | null): string => `${model}|${qs}|${effort ?? ""}`;

function row(map: Record<string, OtelRow>, model: string, qs: QuerySource, effort: string | null): OtelRow | null {
  const k = key(model, qs, effort);
  const hit = map[k];
  if (hit !== undefined) return hit;
  if (Object.keys(map).length >= MAX_ROWS) return null;
  const r: OtelRow = { model, querySource: qs, effort, input: 0, output: 0, cacheRead: 0, cacheCreation: 0, usd: 0 };
  map[k] = r;
  return r;
}

const round = (x: number): number => Math.round(x * 1e9) / 1e9;

/** Incremento de uma amostra (aplica a regra de temporalidade e atualiza o cursor). */
function increment(f: OtelFile, s: MetricSample): number {
  if (s.temporality === "delta") return s.value;
  const ck = `${s.metric}|${key(s.model, s.querySource, s.effort)}|${s.type ?? ""}`;
  const cur = f.cursors[ck];
  let inc = s.value;
  if (cur !== undefined && cur.start === s.start && s.value >= cur.value) inc = s.value - cur.value;
  if (cur !== undefined || Object.keys(f.cursors).length < MAX_CURSORS) f.cursors[ck] = { start: s.start, value: s.value };
  return inc;
}

/** Aplica amostras e eventos de uma requisição; devolve as sessões tocadas. */
export function applyOtel(
  home: string,
  samples: MetricSample[],
  events: ApiRequestEvent[],
  now: Date = new Date(),
): string[] {
  const touched = new Map<string, OtelFile>();
  const file = (id: string): OtelFile => {
    let f = touched.get(id);
    if (f === undefined) {
      f = readOtel(home, id) ?? emptyFile(id);
      touched.set(id, f);
    }
    return f;
  };
  for (const s of samples) {
    const f = file(s.sessionId);
    const inc = increment(f, s);
    const r = row(f.rows, s.model, s.querySource, s.effort);
    if (r === null || inc <= 0) continue;
    if (s.metric === "cost") r.usd = round(r.usd + inc);
    else if (s.type !== null) r[s.type] = Math.round(r[s.type] + inc);
  }
  for (const e of events) {
    const f = file(e.sessionId);
    const r = row(f.events, e.model, e.querySource, e.effort);
    if (r === null) continue;
    r.requests = (r.requests ?? 0) + 1;
    r.usd = round(r.usd + e.usd);
    r.input += e.input;
    r.output += e.output;
    r.cacheRead += e.cacheRead;
    r.cacheCreation += e.cacheCreation;
  }
  for (const [id, f] of touched) {
    f.updatedAt = now.toISOString();
    writeAtomic(join(otelDir(home), `${id}.json`), f);
  }
  return [...touched.keys()];
}

// ---------- uso por modelo ----------

export interface OtelOrigem {
  usd: number;
  tokens: number;
}

export interface OtelModelo {
  modelo: string;
  usd: number;
  entrada: number;
  saida: number;
  cacheLeitura: number;
  cacheCriacao: number;
  cacheHitRate: number | null;
  /** Divisão por `query_source` (principal × subagentes × auxiliares). */
  porOrigem: Record<QuerySource, OtelOrigem>;
  requests: number | null;
}

/** Uso por modelo de uma sessão: das métricas, ou dos eventos quando elas não vieram; null sem dados. */
export function modelUsage(f: OtelFile | null): OtelModelo[] | null {
  if (f === null) return null;
  const fromMetrics = Object.keys(f.rows).length > 0;
  const rows = Object.values(fromMetrics ? f.rows : f.events);
  if (rows.length === 0) return null;
  const by = new Map<string, OtelModelo>();
  for (const r of rows) {
    const m = by.get(r.model) ?? {
      modelo: r.model,
      usd: 0,
      entrada: 0,
      saida: 0,
      cacheLeitura: 0,
      cacheCriacao: 0,
      cacheHitRate: null,
      porOrigem: { main: { usd: 0, tokens: 0 }, subagent: { usd: 0, tokens: 0 }, auxiliary: { usd: 0, tokens: 0 } },
      requests: fromMetrics ? null : 0,
    };
    m.usd += r.usd;
    m.entrada += r.input;
    m.saida += r.output;
    m.cacheLeitura += r.cacheRead;
    m.cacheCriacao += r.cacheCreation;
    const o = m.porOrigem[r.querySource];
    o.usd += r.usd;
    o.tokens += r.input + r.output + r.cacheRead + r.cacheCreation;
    if (m.requests !== null) m.requests += r.requests ?? 0;
    by.set(r.model, m);
  }
  const out = [...by.values()];
  for (const m of out) {
    const denom = m.entrada + m.cacheLeitura + m.cacheCriacao;
    m.cacheHitRate = denom > 0 ? m.cacheLeitura / denom : null;
  }
  return out.sort((a, b) => b.usd - a.usd || a.modelo.localeCompare(b.modelo));
}
