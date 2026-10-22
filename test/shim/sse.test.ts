import { expect, test } from "bun:test";
import { streamAnthropic } from "../../src/shim/sse.ts";

function fakeOpenAIStream(chunks: unknown[], withDone = true): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(c) {
      for (const ch of chunks) c.enqueue(enc.encode(`data: ${JSON.stringify(ch)}\n\n`));
      if (withDone) c.enqueue(enc.encode("data: [DONE]\n\n"));
      c.close();
    },
  });
}

async function collect(
  gen: AsyncGenerator<string>,
): Promise<Array<{ event: string; data: Record<string, unknown> }>> {
  const out: Array<{ event: string; data: Record<string, unknown> }> = [];
  for await (const raw of gen) {
    const nl = raw.indexOf("\n");
    const event = raw.slice(7, nl);
    const data = JSON.parse(
      raw
        .slice(nl + 1)
        .replace(/^data: /, "")
        .trim(),
    );
    out.push({ event, data });
  }
  return out;
}

const events = (evs: Array<{ event: string }>) => evs.map((e) => e.event);

test("stream de texto puro: sequência Anthropic completa", async () => {
  let usage:
    | { inputTokens: number; outputTokens: number; cachedTokens: number; cacheWriteTokens: number }
    | undefined;
  const evs = await collect(
    streamAnthropic(
      fakeOpenAIStream([
        { choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }] },
        { choices: [{ index: 0, delta: { content: "Ola" }, finish_reason: null }] },
        { choices: [{ index: 0, delta: { content: " mundo" }, finish_reason: null }] },
        { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
        {
          choices: [],
          usage: {
            prompt_tokens: 12,
            completion_tokens: 4,
            prompt_tokens_details: { cached_tokens: 8, cache_creation_tokens: 2 },
          },
        },
      ]),
      "claude-sonnet-4-20250514",
      (value) => {
        usage = value;
      },
    ),
  );
  expect(events(evs)).toEqual([
    "message_start",
    "ping",
    "content_block_start",
    "content_block_delta",
    "content_block_delta",
    "content_block_stop",
    "message_delta",
    "message_stop",
  ]);
  expect(evs[0]?.data.message).toMatchObject({
    id: expect.stringMatching(/^msg_/),
    model: "claude-sonnet-4-20250514",
  });
  expect(evs[2]?.data).toEqual({
    type: "content_block_start",
    index: 0,
    content_block: { type: "text", text: "" },
  });
  expect(evs[3]?.data).toEqual({
    type: "content_block_delta",
    index: 0,
    delta: { type: "text_delta", text: "Ola" },
  });
  expect(evs[6]?.data).toEqual({
    type: "message_delta",
    delta: { stop_reason: "end_turn", stop_sequence: null },
    usage: { output_tokens: 4 },
  });
  expect(usage).toEqual({ inputTokens: 12, outputTokens: 4, cachedTokens: 8, cacheWriteTokens: 2 });
});

test("stream de tool call: content_block_start tool_use + input_json_delta", async () => {
  const evs = await collect(
    streamAnthropic(
      fakeOpenAIStream([
        {
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "call_1",
                    type: "function",
                    function: { name: "Read", arguments: "" },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        },
        {
          choices: [
            {
              index: 0,
              delta: { tool_calls: [{ index: 0, function: { arguments: '{"path"' } }] },
              finish_reason: null,
            },
          ],
        },
        {
          choices: [
            {
              index: 0,
              delta: { tool_calls: [{ index: 0, function: { arguments: ':"/x"}' } }] },
              finish_reason: null,
            },
          ],
        },
        { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
        { choices: [], usage: { prompt_tokens: 20, completion_tokens: 8 } },
      ]),
      "m",
    ),
  );
  expect(events(evs)).toEqual([
    "message_start",
    "ping",
    "content_block_start",
    "content_block_delta",
    "content_block_delta",
    "content_block_stop",
    "message_delta",
    "message_stop",
  ]);
  expect(evs[2]?.data).toEqual({
    type: "content_block_start",
    index: 0,
    content_block: { type: "tool_use", id: "call_1", name: "Read", input: {} },
  });
  expect(evs[3]?.data).toMatchObject({
    delta: { type: "input_json_delta", partial_json: '{"path"' },
  });
  expect(evs[6]?.data).toMatchObject({ delta: { stop_reason: "tool_use", stop_sequence: null } });
});

test("texto seguido de tool: fecha o bloco de texto antes de abrir o de tool", async () => {
  const evs = await collect(
    streamAnthropic(
      fakeOpenAIStream([
        { choices: [{ index: 0, delta: { content: "vou ler " }, finish_reason: null }] },
        {
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "c1",
                    type: "function",
                    function: { name: "Read", arguments: "{}" },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        },
        { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
      ]),
      "m",
    ),
  );
  expect(events(evs)).toEqual([
    "message_start",
    "ping",
    "content_block_start", // texto, index 0
    "content_block_delta", // texto
    "content_block_stop", // fecha texto
    "content_block_start", // tool, index 1
    "content_block_delta", // input_json_delta
    "content_block_stop", // fecha tool
    "message_delta",
    "message_stop",
  ]);
  expect(evs[2]?.data).toMatchObject({ index: 0, content_block: { type: "text" } });
  expect(evs[5]?.data).toMatchObject({
    index: 1,
    content_block: { type: "tool_use", name: "Read" },
  });
});

test("dois tool calls paralelos ganham índices 0 e 1", async () => {
  const evs = await collect(
    streamAnthropic(
      fakeOpenAIStream([
        {
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  { index: 0, id: "a", type: "function", function: { name: "X", arguments: "{}" } },
                  { index: 1, id: "b", type: "function", function: { name: "Y", arguments: "{}" } },
                ],
              },
              finish_reason: null,
            },
          ],
        },
        { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
      ]),
      "m",
    ),
  );
  const starts = evs.filter((e) => e.event === "content_block_start");
  expect(starts).toHaveLength(2);
  expect(starts[0]?.data).toMatchObject({ index: 0, content_block: { id: "a", name: "X" } });
  expect(starts[1]?.data).toMatchObject({ index: 1, content_block: { id: "b", name: "Y" } });
  expect(evs.filter((e) => e.event === "content_block_stop")).toHaveLength(2);
});

test("resposta vazia: só message_start/ping/message_delta/message_stop", async () => {
  const evs = await collect(
    streamAnthropic(
      fakeOpenAIStream([{ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }]),
      "m",
    ),
  );
  expect(events(evs)).toEqual(["message_start", "ping", "message_delta", "message_stop"]);
});

test("chunk de erro do upstream vira event: error e encerra", async () => {
  const evs = await collect(
    streamAnthropic(
      fakeOpenAIStream([{ error: { message: "rate limited", type: "rate_limit_error" } }], false),
      "m",
    ),
  );
  expect(events(evs)).toContain("error");
  const errEv = evs.find((e) => e.event === "error");
  expect(errEv?.data).toMatchObject({ type: "error", error: { message: "rate limited" } });
});

test("stream sem [DONE] (só fim do corpo) ainda faz flush", async () => {
  const evs = await collect(
    streamAnthropic(
      fakeOpenAIStream(
        [
          { choices: [{ index: 0, delta: { content: "x" }, finish_reason: null }] },
          { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
        ],
        false,
      ),
      "m",
    ),
  );
  expect(events(evs).slice(-2)).toEqual(["message_delta", "message_stop"]);
});
