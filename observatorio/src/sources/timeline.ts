// Linha do tempo de um run: eventos de events.jsonl em ordem de `seq`, com `detail` curto.
// Campos grandes (inputMessages, toolCallDetails, args, result inteiros) nunca saem daqui.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type RunSummary, toIso } from "./runs.ts";

export interface TimelineEvent {
  seq: number;
  ts: string;
  kind: string;
  agent?: string;
  detail: string;
  // Campos estruturados opcionais: só existem quando o evento bruto os tem com o tipo certo.
  tool?: string;
  /** tool_call: `result` começa com `ERROR:` ou `BLOCKED:`. */
  isError?: boolean;
  phase?: string;
  ok?: boolean;
  model?: string;
  requestedModel?: string;
  inTokens?: number;
  outTokens?: number;
  cachedTokens?: number;
  usd?: number;
  durationMs?: number;
  /** llm_call: duração acima do p95 do run (só com ≥ `SLOW_MIN_CALLS` chamadas); ausente = normal. */
  slow?: boolean;
  /** llm_call: `reasoning_effort` enviado (hx ADR-0042); ausente = padrão do provedor. */
  effort?: string;
  /** delegate/delegate_done: agente delegado (campo bruto `agent`). */
  target?: string;
  /** delegate_done: motivo (campo bruto `reason`). */
  reason?: string;
  /** model_fallback: campos brutos `from` / `to`. */
  fromModel?: string;
  toModel?: string;
}

export const DETAIL_MAX_LEN = 200;

/** Chamada ao modelo em voo: `llm_start` sem `llm_call`/`llm_error` posterior do mesmo agente. */
export interface InFlight {
  agent: string;
  /** Modelo pedido no `llm_start`; null quando o run não fixou modelo. */
  model: string | null;
  /** Horário (ISO) do `llm_start`. */
  since: string;
}

/** Mínimo de `llm_call` com duração para o p95 do run valer como referência de lentidão. */
export const SLOW_MIN_CALLS = 10;

type Raw = Record<string, unknown>;

function clip(text: string, max = DETAIL_MAX_LEN): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function str(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

function resultStart(v: unknown): string {
  if (typeof v === "string") return clip(v, 100);
  if (v === undefined || v === null) return "";
  return clip(JSON.stringify(v), 100);
}

function buildDetail(e: Raw): string {
  const kind = str(e.kind) ?? "";
  switch (kind) {
    case "tool_call": {
      const res = resultStart(e.result);
      return clip(`${str(e.tool) ?? "?"}${res ? `: ${res}` : ""}`);
    }
    case "phase_done":
      return clip(`${str(e.phase) ?? "?"} ok=${String(e.ok)}`);
    case "llm_call": {
      const usd = typeof e.usd === "number" ? e.usd.toFixed(4) : "?";
      const effort = str(e.effort);
      return clip(
        `${str(e.model) ?? "?"}${effort ? ` effort=${effort}` : ""} in=${String(e.inTokens ?? "?")} out=${String(e.outTokens ?? "?")} usd=${usd}`,
      );
    }
    case "run_start":
      return clip(str(e.task) ?? "", 120);
    case "validation":
      return clip(`passed=${String(e.passed)}`);
    case "review":
      return clip(`approved=${String(e.approved)}`);
    case "run_end":
      return clip(`outcome=${str(e.outcome) ?? "?"}`);
    default: {
      const parts: string[] = [];
      for (const key of ["name", "phase", "reason", "outcome", "ok", "passed", "approved", "model"]) {
        const v = e[key];
        if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
          parts.push(`${key}=${String(v)}`);
        }
      }
      return clip(parts.join(" "));
    }
  }
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function addStructured(event: TimelineEvent, raw: Raw): void {
  const tool = str(raw.tool);
  if (tool !== null) event.tool = tool;
  if (event.kind === "tool_call" && typeof raw.result === "string") {
    event.isError = raw.result.startsWith("ERROR:") || raw.result.startsWith("BLOCKED:");
  }
  const phase = str(raw.phase);
  if (phase !== null) event.phase = phase;
  if (typeof raw.ok === "boolean") event.ok = raw.ok;
  const model = str(raw.model);
  if (model !== null) event.model = model;
  const requestedModel = str(raw.requestedModel);
  if (requestedModel !== null) event.requestedModel = requestedModel;
  const effort = str(raw.effort);
  if (effort !== null) event.effort = effort;
  const inTokens = num(raw.inTokens);
  if (inTokens !== null) event.inTokens = inTokens;
  const outTokens = num(raw.outTokens);
  if (outTokens !== null) event.outTokens = outTokens;
  const cachedTokens = num(raw.cachedTokens);
  if (cachedTokens !== null) event.cachedTokens = cachedTokens;
  const usd = num(raw.usd);
  if (usd !== null) event.usd = usd;
  const durationMs = num(raw.durationMs);
  if (durationMs !== null) event.durationMs = durationMs;
  if ((event.kind === "delegate" || event.kind === "delegate_done") && event.agent !== undefined) {
    event.target = event.agent;
  }
  const reason = str(raw.reason);
  if (reason !== null) event.reason = reason;
  if (event.kind === "model_fallback") {
    const from = str(raw.from);
    if (from !== null) event.fromModel = from;
    const to = str(raw.to);
    if (to !== null) event.toModel = to;
  }
}

export function readTimeline(runDir: string): TimelineEvent[] {
  const path = join(runDir, "events.jsonl");
  if (!existsSync(path)) return [];
  const out: { event: TimelineEvent; order: number }[] = [];
  const lines = readFileSync(path, "utf8").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const trimmed = (lines[i] ?? "").trim();
    if (trimmed.length === 0) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue; // linha quebrada: o aviso já sai no RunSummary.warnings
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) continue;
    const raw = parsed as Raw;
    // Contrato: todo evento tem `ts` ISO; evento sem data válida é ignorado.
    const ts = toIso(raw.ts);
    if (ts === null) continue;
    const event: TimelineEvent = {
      seq: typeof raw.seq === "number" ? raw.seq : i + 1,
      ts,
      kind: str(raw.kind) ?? "unknown",
      detail: buildDetail(raw),
    };
    const agent = str(raw.agent);
    if (agent !== null) event.agent = agent;
    addStructured(event, raw);
    out.push({ event, order: i });
  }
  out.sort((a, b) => a.event.seq - b.event.seq || a.order - b.order);
  const events = out.map((o) => o.event);
  markSlow(events);
  return events;
}

// p95 por interpolação linear entre vizinhos: com o "nearest rank" e poucas amostras o p95 é o
// próprio máximo, e nenhuma chamada ficaria acima dele.
function p95(sorted: number[]): number {
  const pos = 0.95 * (sorted.length - 1);
  const lo = Math.floor(pos);
  const a = sorted[lo] ?? 0;
  const b = sorted[Math.min(lo + 1, sorted.length - 1)] ?? a;
  return a + (b - a) * (pos - lo);
}

/** Marca `slow: true` nos `llm_call` com duração acima do p95 do run (≥ `SLOW_MIN_CALLS` chamadas). */
function markSlow(events: TimelineEvent[]): void {
  const calls = events.filter(
    (e): e is TimelineEvent & { durationMs: number } => e.kind === "llm_call" && e.durationMs !== undefined,
  );
  if (calls.length < SLOW_MIN_CALLS) return;
  const limite = p95(calls.map((e) => e.durationMs).sort((a, b) => a - b));
  for (const e of calls) if (e.durationMs > limite) e.slow = true;
}

// Fecham a chamada aberta do agente: a resposta, o erro ou o abort do usuário (que sai sem llm_error).
const FECHA_CHAMADA = new Set(["llm_call", "llm_error", "interrupted"]);

/**
 * Chamada ao modelo em voo: o último `llm_start` de cada agente sem fechamento posterior do mesmo
 * agente. Com mais de uma aberta (filhos em paralelo), vale a mais antiga: é a espera mais longa.
 */
export function inFlightCall(timeline: TimelineEvent[]): InFlight | null {
  const abertas = new Map<string, InFlight>();
  for (const e of timeline) {
    if (e.agent === undefined) continue;
    if (e.kind === "llm_start") abertas.set(e.agent, { agent: e.agent, model: e.model ?? null, since: e.ts });
    else if (FECHA_CHAMADA.has(e.kind)) abertas.delete(e.agent);
  }
  let maisAntiga: InFlight | null = null;
  for (const a of abertas.values()) {
    if (maisAntiga === null || Date.parse(a.since) < Date.parse(maisAntiga.since)) maisAntiga = a;
  }
  return maisAntiga;
}

/** `inFlightCall` só para run em andamento (nem terminado nem congelado por `hx pause`). */
export function inFlightOf(summary: Pick<RunSummary, "outcome" | "paused">, timeline: TimelineEvent[]): InFlight | null {
  if (summary.outcome !== "running" || summary.paused) return null;
  return inFlightCall(timeline);
}
