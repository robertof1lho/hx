// Linha do tempo de um run: eventos de events.jsonl em ordem de `seq`, com `detail` curto.
// Campos grandes (inputMessages, toolCallDetails, args, result inteiros) nunca saem daqui.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { toIso } from "./runs.ts";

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

/** Evento da linha `lineNo` (1-based) de events.jsonl; null para linha vazia, quebrada ou sem `ts`. */
export function timelineEventOf(line: string, lineNo: number): TimelineEvent | null {
  const trimmed = line.trim();
  if (trimmed.length === 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null; // linha quebrada: o aviso já sai no RunSummary.warnings
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const raw = parsed as Raw;
  // Contrato: todo evento tem `ts` ISO; evento sem data válida é ignorado.
  const ts = toIso(raw.ts);
  if (ts === null) return null;
  const event: TimelineEvent = {
    seq: typeof raw.seq === "number" ? raw.seq : lineNo,
    ts,
    kind: str(raw.kind) ?? "unknown",
    detail: buildDetail(raw),
  };
  const agent = str(raw.agent);
  if (agent !== null) event.agent = agent;
  addStructured(event, raw);
  return event;
}

/** Eventos já extraídos (com o número da linha) em ordem de `seq`; empate fica na ordem do arquivo. */
export function sortTimeline(items: { event: TimelineEvent; lineNo: number }[]): TimelineEvent[] {
  return [...items].sort((a, b) => a.event.seq - b.event.seq || a.lineNo - b.lineNo).map((o) => o.event);
}

/** Lê o events.jsonl inteiro, sem cache (o servidor usa `createRunCache`). */
export function readTimeline(runDir: string): TimelineEvent[] {
  const path = join(runDir, "events.jsonl");
  if (!existsSync(path)) return [];
  const out: { event: TimelineEvent; lineNo: number }[] = [];
  const lines = readFileSync(path, "utf8").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const event = timelineEventOf(lines[i] ?? "", i + 1);
    if (event !== null) out.push({ event, lineNo: i + 1 });
  }
  return sortTimeline(out);
}
