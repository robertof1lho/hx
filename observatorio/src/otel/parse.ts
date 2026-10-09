// Análise do OTLP/HTTP-JSON do Claude Code (ADR-0040 do hx, emenda de 2026-10-09). Só extrai o que
// está na lista de permissão: `session.id`, `model`, `type`, `query_source`, `effort` e os
// números. Qualquer outro atributo (prompts, ferramentas, e-mail, ids de conta) é ignorado aqui e
// nunca chega ao disco. Nomes conferidos com code.claude.com (monitoring-usage): métricas
// `claude_code.token.usage` e `claude_code.cost.usage`, evento `claude_code.api_request`.

export const TOKEN_METRIC = "claude_code.token.usage";
export const COST_METRIC = "claude_code.cost.usage";
export const TOKEN_TYPES = ["input", "output", "cacheRead", "cacheCreation"] as const;
export type TokenType = (typeof TOKEN_TYPES)[number];
export const QUERY_SOURCES = ["main", "subagent", "auxiliary"] as const;
export type QuerySource = (typeof QUERY_SOURCES)[number];
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

export const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export interface MetricSample {
  sessionId: string;
  metric: "tokens" | "cost";
  model: string;
  querySource: QuerySource;
  effort: string | null;
  /** Só em `tokens`. */
  type: TokenType | null;
  value: number;
  /** `delta`: o valor é o incremento; `cumulative`: total desde `start`. */
  temporality: "delta" | "cumulative";
  /** `startTimeUnixNano` do ponto (identifica a série cumulativa; muda quando ela reinicia). */
  start: string;
}

export interface ApiRequestEvent {
  sessionId: string;
  model: string;
  querySource: QuerySource;
  effort: string | null;
  usd: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
}

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Atributos OTLP (`[{key, value:{stringValue|intValue|doubleValue}}]`) como mapa. */
export function attrMap(v: unknown): Map<string, string | number> {
  const out = new Map<string, string | number>();
  for (const a of arr(v)) {
    if (!isRec(a) || typeof a.key !== "string" || !isRec(a.value)) continue;
    const x = a.value;
    if (typeof x.stringValue === "string") out.set(a.key, x.stringValue);
    else if (typeof x.intValue === "string" || typeof x.intValue === "number") out.set(a.key, Number(x.intValue));
    else if (typeof x.doubleValue === "number") out.set(a.key, x.doubleValue);
  }
  return out;
}

function str(m: Map<string, string | number>, k: string): string | null {
  const v = m.get(k);
  return typeof v === "string" ? v : null;
}

function numOf(m: Map<string, string | number>, k: string): number {
  const v = m.get(k);
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : 0;
}

export function cleanModel(v: string | null): string | null {
  if (v === null) return null;
  const t = v.trim();
  return /^[A-Za-z0-9._:\-/[\]]{1,100}$/.test(t) ? t : null;
}

/** `query_source` das métricas é main|subagent|auxiliary; o do evento é livre (`repl_main_thread`…). */
export function normalizeSource(v: string | null): QuerySource {
  if (v === null) return "auxiliary";
  if ((QUERY_SOURCES as readonly string[]).includes(v)) return v as QuerySource;
  if (v.includes("main")) return "main";
  if (v.includes("agent")) return "subagent";
  return "auxiliary";
}

function cleanEffort(v: string | null): string | null {
  return v !== null && EFFORTS.includes(v) ? v : null;
}

function pointValue(p: Rec): number | null {
  const raw = p.asDouble ?? p.asInt;
  const n = typeof raw === "string" ? Number(raw) : raw;
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : null;
}

function temporalityOf(v: unknown): "delta" | "cumulative" {
  // 1 = DELTA, 2 = CUMULATIVE (o JSON do OTLP pode trazer o número ou o nome do enum).
  if (v === 1 || v === "1" || v === "AGGREGATION_TEMPORALITY_DELTA") return "delta";
  return "cumulative";
}

export function parseMetrics(body: unknown): MetricSample[] {
  const out: MetricSample[] = [];
  if (!isRec(body)) return out;
  for (const rm of arr(body.resourceMetrics)) {
    if (!isRec(rm)) continue;
    const resAttrs = attrMap(isRec(rm.resource) ? rm.resource.attributes : undefined);
    for (const sm of arr(rm.scopeMetrics)) {
      if (!isRec(sm)) continue;
      for (const m of arr(sm.metrics)) {
        if (!isRec(m) || !isRec(m.sum)) continue;
        const kind = m.name === TOKEN_METRIC ? "tokens" : m.name === COST_METRIC ? "cost" : null;
        if (kind === null) continue;
        const temporality = temporalityOf(m.sum.aggregationTemporality);
        for (const dp of arr(m.sum.dataPoints)) {
          if (!isRec(dp)) continue;
          const a = attrMap(dp.attributes);
          const sessionId = str(a, "session.id") ?? str(resAttrs, "session.id");
          const model = cleanModel(str(a, "model"));
          const value = pointValue(dp);
          if (sessionId === null || !SESSION_ID_RE.test(sessionId) || model === null || value === null) continue;
          let type: TokenType | null = null;
          if (kind === "tokens") {
            const t = str(a, "type");
            if (t === null || !(TOKEN_TYPES as readonly string[]).includes(t)) continue;
            type = t as TokenType;
          }
          out.push({
            sessionId,
            metric: kind,
            model,
            querySource: normalizeSource(str(a, "query_source")),
            effort: cleanEffort(str(a, "effort")),
            type,
            value,
            temporality,
            start:
              typeof dp.startTimeUnixNano === "string" || typeof dp.startTimeUnixNano === "number"
                ? String(dp.startTimeUnixNano)
                : "0",
          });
        }
      }
    }
  }
  return out;
}

export function parseApiRequests(body: unknown): ApiRequestEvent[] {
  const out: ApiRequestEvent[] = [];
  if (!isRec(body)) return out;
  for (const rl of arr(body.resourceLogs)) {
    if (!isRec(rl)) continue;
    const resAttrs = attrMap(isRec(rl.resource) ? rl.resource.attributes : undefined);
    for (const sl of arr(rl.scopeLogs)) {
      if (!isRec(sl)) continue;
      for (const rec of arr(sl.logRecords)) {
        if (!isRec(rec)) continue;
        const a = attrMap(rec.attributes);
        const name = str(a, "event.name");
        const bodyName = isRec(rec.body) && typeof rec.body.stringValue === "string" ? rec.body.stringValue : null;
        const isApi =
          name === "api_request" || name === "claude_code.api_request" || bodyName === "claude_code.api_request";
        if (!isApi) continue;
        const sessionId = str(a, "session.id") ?? str(resAttrs, "session.id");
        const model = cleanModel(str(a, "model"));
        if (sessionId === null || !SESSION_ID_RE.test(sessionId) || model === null) continue;
        out.push({
          sessionId,
          model,
          querySource: normalizeSource(str(a, "query_source")),
          effort: cleanEffort(str(a, "effort")),
          usd: a.has("cost_usd") ? numOf(a, "cost_usd") : numOf(a, "cost_usd_micros") / 1e6,
          input: numOf(a, "input_tokens"),
          output: numOf(a, "output_tokens"),
          cacheRead: numOf(a, "cache_read_tokens"),
          cacheCreation: numOf(a, "cache_creation_tokens"),
        });
      }
    }
  }
  return out;
}
