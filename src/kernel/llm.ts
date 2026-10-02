// paridade: reference/harness/kernel/llm.py
import { createHash } from "node:crypto";
import type { Usage } from "./budget.ts";
import { providerFor } from "./quota.ts";
export { providerFor };

/**
 * Id de trace W3C (32 hex) derivado do runId — mesmo algoritmo do
 * `createTraceId(seed)` do @langfuse/tracing (sha256, primeiros 32 hex), sem
 * puxar o SDK para o núcleo. O shim recebe este id em `X-Langfuse-Trace-Id` e o
 * LangfuseExporter abre o trace raiz com ele: as duas pontas caem no mesmo trace.
 */
export function langfuseTraceId(runId: string): string {
  return createHash("sha256").update(runId).digest("hex").slice(0, 32);
}

export class LLMError extends Error {
  constructor(
    message: string,
    /** Status HTTP do proxy, quando houve resposta (429 = cooldown/rate limit). */
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = "LLMError";
  }
}

export interface Message {
  role: string;
  content: string | null;
  [k: string]: unknown;
}

export interface ToolSchema {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface LLMReply {
  content: string | null;
  toolCalls: ToolCall[];
  raw: unknown;
  usage: Usage;
  provider: string | null;
  /** Modelo que respondeu de fato — difere do pedido quando houve fallback. */
  model?: string;
}

export interface TraceContext {
  runId: string;
  /** Sessão interativa (`openSession`): a trace passa a ser a da sessão. */
  sessionId?: string;
  agent: string;
  iteration: number;
}

export interface LLMClientOpts {
  baseUrl?: string;
  apiKey?: string;
  defaultModel?: string;
  prices?: Record<string, { input: number; output: number }>;
  quotaMap?: Record<string, string>;
  /** Modelo → alternativas tentadas em ordem quando o proxy devolve 429.
   *  Uma lista simples vale para o defaultModel. */
  fallbackModels?: string[] | Record<string, string[]>;
  temperature?: number;
  timeout?: number;
}

interface RawChoice {
  message?: { content?: string | null; tool_calls?: RawToolCall[] };
  delta?: { content?: string | null; tool_calls?: RawToolCall[] };
}
interface RawToolCall {
  index?: number;
  id?: string;
  function?: { name?: string; arguments?: string };
}
interface RawPayload {
  choices?: RawChoice[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

export class LLMClient {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly defaultModel: string;
  readonly prices: Record<string, { input: number; output: number }>;
  readonly quotaMap: Record<string, string>;
  readonly fallbackModels: Record<string, string[]>;
  readonly temperature: number;
  readonly timeout: number;

  constructor(opts: LLMClientOpts = {}) {
    this.baseUrl = (opts.baseUrl ?? "http://127.0.0.1:8317/v1").replace(/\/+$/, "");
    this.apiKey = opts.apiKey ?? "";
    this.defaultModel = opts.defaultModel ?? "gpt-5.5";
    this.prices = opts.prices ?? {};
    this.quotaMap = opts.quotaMap ?? {};
    this.fallbackModels = Array.isArray(opts.fallbackModels)
      ? { [this.defaultModel]: opts.fallbackModels }
      : (opts.fallbackModels ?? {});
    this.temperature = opts.temperature ?? 0;
    this.timeout = opts.timeout ?? 180_000;
  }

  async complete(
    messages: Message[],
    tools: ToolSchema[] | null = null,
    model: string | null = null,
    onChunk: ((delta: string) => void) | null = null,
    trace?: TraceContext,
  ): Promise<LLMReply> {
    const m = model || this.defaultModel; // '' cai no default, como o `or` do Python
    return this.#attempt(messages, tools, m, onChunk, trace, new Set(), new Set());
  }

  /**
   * Uma tentativa contra o proxy. Em 429 (cooldown do provedor) tenta o próximo
   * fallback de `m` ainda não tentado nesta chamada — o conjunto `attempted`
   * impede ciclo (a → b → a). Timeout/falha de conexão: repete `m` uma vez
   * (`retried`) e depois segue a mesma cadeia de fallback — achado no hx run
   * --ui paralelo, em que o proxy saturado matava o run inteiro. Qualquer outro
   * erro, ou cadeia esgotada, propaga.
   */
  async #attempt(
    messages: Message[],
    tools: ToolSchema[] | null,
    m: string,
    onChunk: ((delta: string) => void) | null,
    trace: TraceContext | undefined,
    attempted: Set<string>,
    retried: Set<string>,
  ): Promise<LLMReply> {
    attempted.add(m);
    const body: Record<string, unknown> = { model: m, messages, temperature: this.temperature };
    if (tools?.length) body.tools = tools;
    if (onChunk) {
      body.stream = true;
      body.stream_options = { include_usage: true };
    }

    let resp: Response;
    try {
      resp = await fetch(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.apiKey}`,
          ...(trace
            ? {
                // Trace onde o hx registra a chamada: a da sessão interativa,
                // se houver; senão a do run (ADR-0011, emenda 2026-10-01).
                "X-Langfuse-Trace-Id": langfuseTraceId(trace.sessionId ?? trace.runId),
                "X-Hx-Run-Id": trace.runId,
                ...(trace.sessionId ? { "X-Hx-Session-Id": trace.sessionId } : {}),
                "X-Hx-Agent": trace.agent,
                "X-Hx-Iteration": String(trace.iteration),
              }
            : {}),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeout),
      });
    } catch (e) {
      if (!retried.has(m)) {
        retried.add(m);
        return this.#attempt(messages, tools, m, onChunk, trace, attempted, retried);
      }
      const next = (this.fallbackModels[m] ?? []).find((f) => !attempted.has(f));
      if (next) return this.#attempt(messages, tools, next, onChunk, trace, attempted, retried);
      throw new LLMError(`falha de conexão com o proxy em ${this.baseUrl}: ${String(e)}`);
    }
    if (!resp.ok) {
      const detail = (await resp.text()).slice(0, 500);
      if (resp.status === 429) {
        const next = (this.fallbackModels[m] ?? []).find((f) => !attempted.has(f));
        if (next) return this.#attempt(messages, tools, next, onChunk, trace, attempted, retried);
      }
      throw new LLMError(`HTTP ${resp.status} do proxy: ${detail}`, resp.status);
    }
    if (onChunk) return this.#readStream(resp, m, onChunk);
    return this.#replyFromPayload((await resp.json()) as RawPayload, m);
  }

  #replyFromPayload(payload: RawPayload, model: string): LLMReply {
    const msg = payload.choices?.[0]?.message ?? {};
    const calls: ToolCall[] = (msg.tool_calls ?? []).map((tc) => ({
      id: tc.id ?? "",
      name: tc.function?.name ?? "",
      arguments: tc.function?.arguments ?? "",
    }));
    const inTok = payload.usage?.prompt_tokens ?? 0;
    const outTok = payload.usage?.completion_tokens ?? 0;
    return this.#buildReply(msg.content ?? null, calls, inTok, outTok, payload, model);
  }

  async #readStream(
    resp: Response,
    model: string,
    onChunk: (delta: string) => void,
  ): Promise<LLMReply> {
    const parts: string[] = [];
    const frags = new Map<number, { id: string | null; name: string | null; arguments: string }>();
    let usage: { prompt_tokens?: number; completion_tokens?: number } | undefined;

    const reader = resp.body?.getReader();
    if (!reader) throw new LLMError("resposta de streaming sem corpo");
    const decoder = new TextDecoder();
    let buf = "";
    let streamDone = false;
    while (!streamDone) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const line of lines) {
        const t = line.trim();
        if (!t.startsWith("data: ")) continue;
        const data = t.slice(6);
        if (data === "[DONE]") {
          streamDone = true;
          break;
        }
        let chunk: RawPayload;
        try {
          chunk = JSON.parse(data) as RawPayload;
        } catch {
          continue;
        }
        // objeto `usage` vazio não conta como "veio usage" (em JS `{}` é truthy)
        if (chunk.usage && Object.keys(chunk.usage).length > 0) usage = chunk.usage;
        const delta = chunk.choices?.[0]?.delta ?? {};
        if (delta.content) {
          parts.push(delta.content);
          onChunk(delta.content);
        }
        for (const tc of delta.tool_calls ?? []) {
          const i = tc.index ?? 0;
          let slot = frags.get(i);
          if (!slot) {
            slot = { id: null, name: null, arguments: "" };
            frags.set(i, slot);
          }
          if (tc.id) slot.id = tc.id;
          if (tc.function?.name) slot.name = tc.function.name;
          if (tc.function?.arguments) slot.arguments += tc.function.arguments;
        }
      }
    }
    // saímos no [DONE] sem drenar o corpo — libera o socket para reuso.
    if (streamDone) await reader.cancel().catch(() => {});

    const text = parts.join("");
    const calls: ToolCall[] = [...frags.keys()]
      .sort((a, b) => a - b)
      .map((i) => {
        const s = frags.get(i)!;
        return { id: s.id ?? "", name: s.name ?? "", arguments: s.arguments };
      });
    const estimated = usage === undefined;
    const inTok = usage?.prompt_tokens ?? 0;
    const outTok = usage?.completion_tokens ?? (estimated ? Math.floor(text.length / 4) : 0);
    const raw = estimated ? { usageEstimated: true } : { streamed: true };
    return this.#buildReply(text || null, calls, inTok, outTok, raw, model);
  }

  #buildReply(
    content: string | null,
    calls: ToolCall[],
    inTok: number,
    outTok: number,
    raw: unknown,
    model: string,
  ): LLMReply {
    const price = this.prices[model] ?? { input: 0, output: 0 };
    const costUsd = (inTok * price.input + outTok * price.output) / 1_000_000;
    return {
      content,
      toolCalls: calls,
      raw,
      usage: { inputTokens: inTok, outputTokens: outTok, costUsd },
      provider: providerFor(model, this.quotaMap),
      model,
    };
  }
}
