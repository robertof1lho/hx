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
  /** llm_call: teto da compactação do loop (só com ela ligada). */
  compactAtTokens?: number;
  /** llm_call: janela do modelo (só quando o projeto a declara em `[model_catalog]`). */
  contextWindow?: number;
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
  /** web_access, authorization_granted, auto_command, auto_blocked, tool_call_blocked (aba "acessos"). */
  access?: AccessFields;
}

/**
 * Campos dos eventos de acesso, como o hx os grava: `web_access` (src/tools/web.ts),
 * `authorization_granted`/`auto_command`/`auto_blocked` (src/permissions/auto.ts) e
 * `tool_call_blocked` (src/kernel/loop.ts). `agent`, `tool` e `reason` ficam no evento.
 */
export interface AccessFields {
  /** web_fetch: URL pedida. */
  url?: string;
  /** web_search: termos da busca. */
  query?: string;
  /** URL final depois dos redirecionamentos (só em sucesso). */
  finalUrl?: string;
  status?: number;
  bytes?: number;
  ms?: number;
  /** `ok`, `blocked` ou `error`. */
  outcome?: string;
  /** web_access de worker (src/workers/runner.ts): id e perfil do worker. */
  workerId?: string;
  profile?: string;
  /** auto_command/auto_blocked: o comando ou o caminho pedido. */
  command?: string;
  path?: string;
  classification?: string;
  /** auto_blocked: piso duro do modo auto (ninguém autoriza). */
  floor?: boolean;
  /** auto_blocked do shell: caminhos protegidos restaurados. */
  undone?: string[];
  /** auto_command: quem autorizou (`auto` ou o perfil que concedeu). */
  authorizedBy?: string;
  /** authorization_granted: o padrão concedido, quem concedeu e o id. */
  pattern?: string;
  by?: string;
  grantId?: string;
  /** tool_call_blocked: o caminho ou comando bloqueado. */
  target?: string;
}

const ACCESS_KINDS = new Set(["web_access", "authorization_granted", "auto_command", "auto_blocked", "tool_call_blocked"]);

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

/**
 * hx ADR-0043: resumo do ledger por critério de uma revisão — `1/7 falhando (C1 há 3 rodadas)`,
 * ou `7/7 atendidos` quando nada falha.
 */
function ledgerDetail(e: Raw): string {
  const total = typeof e.total === "number" ? e.total : 0;
  const failing = Array.isArray(e.failing) ? e.failing.length : 0;
  if (failing === 0) return `${total}/${total} atendidos`;
  const oldest = e.oldest as Raw | undefined;
  const id = str(oldest?.id);
  const rounds = typeof oldest?.rounds === "number" ? oldest.rounds : null;
  const since = id && rounds !== null ? ` (${id} há ${rounds} ${rounds === 1 ? "rodada" : "rodadas"})` : "";
  return `${failing}/${total} falhando${since}`;
}

/** hx ADR-0043: os dois juízes do painel com o veredito de cada um. */
function panelDetail(e: Raw): string {
  const judges = Array.isArray(e.judges) ? e.judges.map(String) : [];
  const verdicts = Array.isArray(e.verdicts) ? e.verdicts.map(String) : [];
  const parts = judges.map((j, i) => `${j} ${verdicts[i] === "approved" ? "✓" : "✗"}`);
  return `painel: ${parts.join(" · ")}`;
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
    case "review_ledger":
      return clip(ledgerDetail(e));
    case "review_panel":
      return clip(panelDetail(e));
    case "run_end":
      return clip(`outcome=${str(e.outcome) ?? "?"}`);
    case "web_access": {
      const status = num(e.status);
      return clip(`${str(e.tool) ?? "?"} ${str(e.url) ?? str(e.query) ?? "?"}${status !== null ? ` ${status}` : ""}`);
    }
    case "authorization_granted":
      return clip(`${str(e.pattern) ?? "?"} para ${str(e.agent) ?? "?"} por ${str(e.by) ?? "?"}`);
    case "auto_command":
      return clip(`${str(e.command) ?? str(e.path) ?? "?"} por ${str(e.authorizedBy) ?? "auto"}`);
    case "auto_blocked":
    case "tool_call_blocked":
      return clip(`${str(e.command) ?? str(e.path) ?? str(e.target) ?? str(e.tool) ?? "?"}: ${str(e.reason) ?? "?"}`);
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

function accessFields(raw: Raw): AccessFields | null {
  const out: AccessFields = {};
  for (const k of ["url", "query", "finalUrl", "outcome", "workerId", "profile", "command", "path", "classification", "authorizedBy", "pattern", "by", "grantId", "target"] as const) {
    const v = str(raw[k]);
    if (v !== null) out[k] = v;
  }
  for (const k of ["status", "bytes", "ms"] as const) {
    const v = num(raw[k]);
    if (v !== null) out[k] = v;
  }
  if (typeof raw.floor === "boolean") out.floor = raw.floor;
  if (Array.isArray(raw.undone)) out.undone = raw.undone.filter((u): u is string => typeof u === "string");
  return Object.keys(out).length > 0 ? out : null;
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
  // hx ADR-0043: ledger e painel da revisão trazem o veredito em `approved` (vira ✓/✗ na TUI).
  if ((event.kind === "review_ledger" || event.kind === "review_panel") && typeof raw.approved === "boolean")
    event.ok = raw.approved;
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
  const compactAtTokens = num(raw.compactAtTokens);
  if (compactAtTokens !== null) event.compactAtTokens = compactAtTokens;
  const contextWindow = num(raw.contextWindow);
  if (contextWindow !== null) event.contextWindow = contextWindow;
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
  if (ACCESS_KINDS.has(event.kind)) {
    const access = accessFields(raw);
    if (access !== null) event.access = access;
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
  return markSlow([...items].sort((a, b) => a.event.seq - b.event.seq || a.lineNo - b.lineNo).map((o) => o.event));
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

// p95 por interpolação linear entre vizinhos: com o "nearest rank" e poucas amostras o p95 é o
// próprio máximo, e nenhuma chamada ficaria acima dele.
function p95(sorted: number[]): number {
  const pos = 0.95 * (sorted.length - 1);
  const lo = Math.floor(pos);
  const a = sorted[lo] ?? 0;
  const b = sorted[Math.min(lo + 1, sorted.length - 1)] ?? a;
  return a + (b - a) * (pos - lo);
}

/**
 * `slow: true` nos `llm_call` com duração acima do p95 do run (≥ `SLOW_MIN_CALLS` chamadas). Devolve
 * cópias só dos marcados e não muta a entrada: o cache do servidor guarda os eventos, e o p95 muda
 * enquanto o run cresce.
 */
function markSlow(events: TimelineEvent[]): TimelineEvent[] {
  const durations = events
    .filter((e) => e.kind === "llm_call" && e.durationMs !== undefined)
    .map((e) => e.durationMs as number);
  if (durations.length < SLOW_MIN_CALLS) return events;
  const limite = p95(durations.sort((a, b) => a - b));
  return events.map((e) =>
    e.kind === "llm_call" && e.durationMs !== undefined && e.durationMs > limite ? { ...e, slow: true } : e,
  );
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
