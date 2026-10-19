import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { getVersion } from "../version.ts";
import { hasValidToolHistory } from "./context.ts";
import { isObj } from "./util.ts";

/** Enviado como `x-langfuse-sdk-version` — identifica a origem do trace para o Langfuse. */
const SHIM_SDK_VERSION = getVersion();

export interface ObservabilityConfig {
  enabled: boolean;
  log: string;
}

export interface LangfuseConfig {
  enabled: boolean;
  host: string;
  publicKey: string;
  secretKey: string;
}

export interface TraceContext {
  langfuseTraceId?: string;
  hxRunId?: string;
  hxAgent?: string;
  hxIteration?: string;
  /** Id do usuário associado ao trace (chave OTel canônica `user.id`, sem prefixo `langfuse.`). */
  userId?: string;
  /** Id de sessão associado ao trace (chave OTel canônica `session.id`, sem prefixo `langfuse.`). */
  sessionId?: string;
  /** Resumo estrutural (não-sensível) do request, usado como langfuse.observation.input do span raiz. */
  input?: unknown;
}

/**
 * Atributos que só fazem sentido no span raiz de um trace lógico (não são
 * "metadata" estrutural genérica, têm chaves OTel/Langfuse próprias).
 */
export interface TraceAttributes {
  userId?: string;
  sessionId?: string;
  /** Input estrutural da observation raiz (nunca prompt/conteúdo — ver comentário de TraceLogger). */
  input?: unknown;
}

export interface ToolHistorySummary {
  messages: number;
  assistantToolUses: number;
  toolResults: number;
  assistantToolUseIds: string[];
  toolResultIds: string[];
  valid: boolean;
}

export interface OpenAIToolSummary {
  messages: number;
  assistantToolCalls: number;
  toolMessages: number;
  toolCallIds: string[];
  toolResultIds: string[];
}

export function summarizeAnthropicTools(value: unknown): ToolHistorySummary {
  const messages =
    isObj(value) && Array.isArray(value.messages)
      ? value.messages
      : Array.isArray(value)
        ? value
        : [];
  const assistantToolUseIds: string[] = [];
  const toolResultIds: string[] = [];
  for (const message of messages) {
    if (!isObj(message) || !Array.isArray(message.content)) continue;
    for (const part of message.content) {
      if (!isObj(part)) continue;
      if (message.role === "assistant" && part.type === "tool_use") {
        const id = String(part.id ?? "").trim();
        if (id) assistantToolUseIds.push(id);
      }
      if (part.type === "tool_result") {
        const id = String(part.tool_use_id ?? "").trim();
        if (id) toolResultIds.push(id);
      }
    }
  }
  return {
    messages: messages.length,
    assistantToolUses: assistantToolUseIds.length,
    toolResults: toolResultIds.length,
    assistantToolUseIds,
    toolResultIds,
    valid: hasValidToolHistory(messages),
  };
}

export function summarizeOpenAITools(value: unknown): OpenAIToolSummary {
  const messages = isObj(value) && Array.isArray(value.messages) ? value.messages : [];
  const toolCallIds: string[] = [];
  const toolResultIds: string[] = [];
  for (const message of messages) {
    if (!isObj(message)) continue;
    if (Array.isArray(message.tool_calls)) {
      for (const call of message.tool_calls) {
        if (!isObj(call)) continue;
        const id = String(call.id ?? "").trim();
        if (id) toolCallIds.push(id);
      }
    }
    if (message.role === "tool") {
      const id = String(message.tool_call_id ?? "").trim();
      if (id) toolResultIds.push(id);
    }
  }
  return {
    messages: messages.length,
    assistantToolCalls: toolCallIds.length,
    toolMessages: toolResultIds.length,
    toolCallIds,
    toolResultIds,
  };
}

/** Deriva um id hex determinístico (para traceId/spanId OTLP) a partir de uma seed arbitrária. */
export function hexId(seed: string, bytes: number): string {
  return createHash("sha256")
    .update(seed)
    .digest("hex")
    .slice(0, bytes * 2);
}

function nowUnixNano(): string {
  return String(BigInt(Date.now()) * 1_000_000n);
}

type OtlpAnyValue =
  | { stringValue: string }
  | { boolValue: boolean }
  | { intValue: string }
  | { doubleValue: number }
  | { arrayValue: { values: OtlpAnyValue[] } }
  | { kvlistValue: { values: { key: string; value: OtlpAnyValue }[] } };

function toOtlpValue(value: unknown): OtlpAnyValue {
  if (value === null || value === undefined) return { stringValue: "" };
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "boolean") return { boolValue: value };
  if (typeof value === "number")
    return Number.isInteger(value) ? { intValue: String(value) } : { doubleValue: value };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(toOtlpValue) } };
  if (typeof value === "object") {
    return {
      kvlistValue: {
        values: Object.entries(value as Record<string, unknown>).map(([key, val]) => ({
          key,
          value: toOtlpValue(val),
        })),
      },
    };
  }
  return { stringValue: String(value) };
}

function toOtlpAttributes(attrs: Record<string, unknown>): { key: string; value: OtlpAnyValue }[] {
  return Object.entries(attrs)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => ({ key, value: toOtlpValue(value) }));
}

/** Prefixa cada chave de metadata estrutural como atributo langfuse.observation.metadata.* (OTel data model). */
function metadataAttributes(metadata: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (value === undefined) continue;
    out[`langfuse.observation.metadata.${key}`] = value;
  }
  return out;
}

/** Serializa um valor estrutural para um atributo langfuse.observation.input/output: string crua se já for string, senão JSON.stringify. */
function serializeStructural(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

const MAX_TRACKED_ROOT_SPANS = 5000;

/**
 * Exporta traces via OTLP HTTP/JSON para o endpoint nativo do Langfuse
 * (/api/public/otel/v1/traces), substituindo a antiga API de ingestion
 * batelada. traceId/spanId seguem a codificação hex exigida pelo OTLP JSON
 * (não é base64 — ver opentelemetry-proto/docs/specification.md).
 */
export class LangfuseExporter {
  #enabled: boolean;
  #endpoint: string;
  #authorization: string;
  #publicKey: string;
  #rootSpanIds = new Map<string, string>();

  constructor(config: LangfuseConfig) {
    this.#enabled = config.enabled && Boolean(config.host && config.publicKey && config.secretKey);
    this.#endpoint = `${config.host.replace(/\/+$/, "")}/api/public/otel/v1/traces`;
    this.#authorization = `Basic ${btoa(`${config.publicKey}:${config.secretKey}`)}`;
    this.#publicKey = config.publicKey;
  }

  trace(
    id: string,
    name: string,
    metadata: Record<string, unknown>,
    attrs: TraceAttributes = {},
  ): void {
    if (!this.#enabled) return;
    const traceId = hexId(id, 16);
    const spanId = hexId(`${id}:root`, 8);
    if (this.#rootSpanIds.size >= MAX_TRACKED_ROOT_SPANS) {
      const oldestKey = this.#rootSpanIds.keys().next().value;
      if (oldestKey !== undefined) this.#rootSpanIds.delete(oldestKey);
    }
    this.#rootSpanIds.set(traceId, spanId);
    // O span raiz é simultaneamente o trace E sua primeira observation: recebe
    // langfuse.trace.* (nível trace) e langfuse.observation.* (nível observation).
    this.#sendSpan(traceId, spanId, undefined, name, {
      "langfuse.trace.name": name,
      "langfuse.observation.type": "span",
      ...(attrs.userId ? { "user.id": attrs.userId } : {}),
      ...(attrs.sessionId ? { "session.id": attrs.sessionId } : {}),
      ...(attrs.input !== undefined
        ? { "langfuse.observation.input": serializeStructural(attrs.input) }
        : {}),
      ...metadataAttributes(metadata),
    });
  }

  span(
    traceId: string,
    name: string,
    metadata: Record<string, unknown>,
    observationType = "event",
  ): void {
    if (!this.#enabled) return;
    const hexTraceId = hexId(traceId, 16);
    const parentSpanId = this.#rootSpanIds.get(hexTraceId);
    const spanId = hexId(`${traceId}:${crypto.randomUUID()}`, 8);
    this.#sendSpan(hexTraceId, spanId, parentSpanId, name, {
      "langfuse.observation.type": observationType,
      ...metadataAttributes(metadata),
    });
  }

  #sendSpan(
    traceId: string,
    spanId: string,
    parentSpanId: string | undefined,
    name: string,
    attrs: Record<string, unknown>,
  ): void {
    const now = nowUnixNano();
    const span: Record<string, unknown> = {
      traceId,
      spanId,
      name,
      startTimeUnixNano: now,
      endTimeUnixNano: now,
      attributes: toOtlpAttributes(attrs),
    };
    if (parentSpanId) span.parentSpanId = parentSpanId;
    const body = {
      resourceSpans: [
        {
          resource: { attributes: toOtlpAttributes({ "service.name": "anthropic-shim" }) },
          scopeSpans: [{ scope: { name: "anthropic-shim" }, spans: [span] }],
        },
      ],
    };
    void fetch(this.#endpoint, {
      method: "POST",
      headers: {
        authorization: this.#authorization,
        "content-type": "application/json",
        "x-langfuse-ingestion-version": "4",
        // Sem estes três headers o Langfuse não reconhece a origem como um SDK
        // válido e classifica a ingestão como "Custom instrumentation" na UI
        // (ver LangfuseSpanProcessor em @langfuse/otel, que envia o mesmo trio).
        "x-langfuse-sdk-name": "anthropic-shim",
        "x-langfuse-sdk-version": SHIM_SDK_VERSION,
        "x-langfuse-public-key": this.#publicKey,
      },
      body: JSON.stringify(body),
    }).catch(() => undefined);
  }
}

/** Trace JSONL local estrutural; nunca persiste prompts, schemas, argumentos ou resultados de tools. */
export class TraceLogger {
  private readonly logPath: string;
  constructor(
    private readonly config: ObservabilityConfig,
    private readonly langfuse?: LangfuseExporter,
  ) {
    this.logPath = config.log ? resolve(config.log) : "";
  }

  start(method: string, path: string, context: TraceContext = {}): RequestTrace {
    return new RequestTrace(this, crypto.randomUUID(), method, path, context);
  }

  write(event: Record<string, unknown>): void {
    if (this.config.enabled && this.logPath) {
      try {
        mkdirSync(dirname(this.logPath), { recursive: true });
        appendFileSync(
          this.logPath,
          `${JSON.stringify({ timestamp: new Date().toISOString(), ...event })}\n`,
        );
      } catch (error) {
        console.warn(`observability trace disabled for this event: ${String(error)}`);
      }
    }
    const traceId = typeof event.langfuse_trace_id === "string" ? event.langfuse_trace_id : "";
    const stage = typeof event.stage === "string" ? event.stage : "event";
    if (traceId)
      this.langfuse?.span(traceId, `shim.${stage}`, event, observationTypeForStage(stage));
  }

  createLangfuseTrace(
    id: string,
    metadata: Record<string, unknown>,
    attrs: TraceAttributes = {},
  ): void {
    this.langfuse?.trace(id, "anthropic-shim", metadata, attrs);
  }
}

/**
 * `upstream_request_prepared`/`upstream_response` representam a chamada real
 * ao modelo upstream — mapeiam para `generation` (não `span` genérico) no
 * data model do Langfuse. Os demais estágios são eventos pontuais sem
 * duração própria (`event`), conforme já feito antes desta correção.
 */
function observationTypeForStage(stage: string): string {
  if (stage === "upstream_request_prepared" || stage === "upstream_response") return "generation";
  return "event";
}

export class RequestTrace {
  readonly langfuseTraceId: string;
  constructor(
    private readonly logger: TraceLogger,
    readonly id: string,
    method: string,
    path: string,
    context: TraceContext,
  ) {
    this.langfuseTraceId = context.langfuseTraceId || id;
    const metadata = {
      trace_id: id,
      method,
      path,
      hx_run_id: context.hxRunId,
      hx_agent: context.hxAgent,
      hx_iteration: context.hxIteration,
    };
    if (!context.langfuseTraceId)
      this.logger.createLangfuseTrace(this.langfuseTraceId, metadata, {
        userId: context.userId,
        sessionId: context.sessionId,
        input: context.input,
      });
    this.event("request_received", {
      method,
      path,
      linked_to_parent_trace: Boolean(context.langfuseTraceId),
    });
  }

  event(stage: string, data: Record<string, unknown> = {}): void {
    this.logger.write({
      trace_id: this.id,
      langfuse_trace_id: this.langfuseTraceId,
      stage,
      ...data,
    });
  }
}
