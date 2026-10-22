// Reconstrói o stream SSE da Anthropic a partir do stream SSE OpenAI do CLIProxy.
//
// Anthropic:  message_start · [content_block_start/_delta/_stop]* · message_delta · message_stop
// Bloco 0 é reservado para texto; blocos de tool_use vêm a seguir, por índice.
import { isObj, mapStopReason, num } from "./util.ts";

function sse(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export async function* streamAnthropic(
  body: ReadableStream<Uint8Array>,
  requestedModel: string,
  onUsage?: (usage: {
    inputTokens: number;
    outputTokens: number;
    cachedTokens: number;
    cacheWriteTokens: number;
  }) => void,
): AsyncGenerator<string> {
  const msgId = `msg_${crypto.randomUUID()}`;
  let started = false;
  let textOpen = false;
  let textClosed = false;
  let nextIndex = 0;
  const tools = new Map<number, { idx: number }>();
  let stopReason: string | null = null;
  let promptTokens = 0;
  let completionTokens = 0;
  let cachedTokens = 0;
  let cacheWriteTokens = 0;

  function* start(): Generator<string> {
    started = true;
    yield sse("message_start", {
      type: "message_start",
      message: {
        id: msgId,
        type: "message",
        role: "assistant",
        model: requestedModel,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: promptTokens, output_tokens: 0 },
      },
    });
    yield sse("ping", { type: "ping" });
  }

  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let done = false;

  while (!done) {
    const { done: d, value } = await reader.read();
    if (d) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop() ?? "";

    for (const line of lines) {
      const t = line.trim();
      if (!t.startsWith("data:")) continue;
      const payload = t.slice(5).trim();
      if (payload === "[DONE]") {
        done = true;
        break;
      }

      let chunk: Record<string, unknown>;
      try {
        const parsed: unknown = JSON.parse(payload);
        if (!isObj(parsed)) continue;
        chunk = parsed;
      } catch {
        continue;
      }

      if (isObj(chunk.error)) {
        if (!started) yield* start();
        yield sse("error", {
          type: "error",
          error: {
            type: "api_error",
            message: String(chunk.error.message ?? "upstream error"),
          },
        });
        done = true;
        break;
      }

      if (isObj(chunk.usage)) {
        promptTokens = num(chunk.usage.prompt_tokens) || promptTokens;
        completionTokens = num(chunk.usage.completion_tokens) || completionTokens;
        const details = isObj(chunk.usage.prompt_tokens_details)
          ? chunk.usage.prompt_tokens_details
          : {};
        cachedTokens = num(details.cached_tokens) || cachedTokens;
        cacheWriteTokens =
          num(details.cache_creation_tokens) ||
          num(chunk.usage.cache_creation_input_tokens) ||
          cacheWriteTokens;
      }

      const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
      const choice = isObj(choices[0]) ? choices[0] : undefined;
      if (!choice) continue;
      const delta = isObj(choice.delta) ? choice.delta : {};

      if (!started) yield* start();

      // texto
      if (typeof delta.content === "string" && delta.content.length > 0 && !textClosed) {
        if (!textOpen) {
          textOpen = true;
          if (nextIndex === 0) nextIndex = 1;
          yield sse("content_block_start", {
            type: "content_block_start",
            index: 0,
            content_block: { type: "text", text: "" },
          });
        }
        yield sse("content_block_delta", {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: delta.content },
        });
      }

      // tool calls
      if (Array.isArray(delta.tool_calls)) {
        for (const tcRaw of delta.tool_calls) {
          if (!isObj(tcRaw)) continue;
          const oi = num(tcRaw.index);
          const fn = isObj(tcRaw.function) ? tcRaw.function : {};
          const toolId = String(tcRaw.id ?? "").trim();

          // Validação: tool_call DEVE ter ID não-vazio
          // Se OpenAI gerou um ID, use-o. Caso contrário, gere um fallback deterministico.
          const finalToolId = toolId || `toolu_${oi}_fallback`;

          let entry = tools.get(oi);
          if (!entry) {
            if (textOpen && !textClosed) {
              textClosed = true;
              yield sse("content_block_stop", { type: "content_block_stop", index: 0 });
            }
            const idx = nextIndex++;
            entry = { idx };
            tools.set(oi, entry);
            yield sse("content_block_start", {
              type: "content_block_start",
              index: idx,
              content_block: {
                type: "tool_use",
                id: finalToolId,
                name: String(fn.name ?? ""),
                input: {},
              },
            });
          }
          if (typeof fn.arguments === "string" && fn.arguments.length > 0) {
            yield sse("content_block_delta", {
              type: "content_block_delta",
              index: entry.idx,
              delta: { type: "input_json_delta", partial_json: fn.arguments },
            });
          }
        }
      }

      if (choice.finish_reason != null) {
        stopReason = mapStopReason(choice.finish_reason);
      }
    }
  }

  // flush
  if (!started) yield* start();
  if (textOpen && !textClosed) {
    yield sse("content_block_stop", { type: "content_block_stop", index: 0 });
  }
  for (const { idx } of tools.values()) {
    yield sse("content_block_stop", { type: "content_block_stop", index: idx });
  }
  yield sse("message_delta", {
    type: "message_delta",
    delta: { stop_reason: stopReason ?? "end_turn", stop_sequence: null },
    usage: { output_tokens: completionTokens },
  });
  onUsage?.({
    inputTokens: promptTokens,
    outputTokens: completionTokens,
    cachedTokens,
    cacheWriteTokens,
  });
  yield sse("message_stop", { type: "message_stop" });
}
