// paridade: reference/tests/test_llm_http.py, test_quota.py
import { expect, test } from "bun:test";
import { LLMClient, LLMError, langfuseTraceId, providerFor } from "../../src/kernel/llm.ts";

function fakeServer(handler: (body: unknown, req: Request) => Response): {
  url: string;
  stop: () => void;
} {
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      return handler(await req.json(), req);
    },
  });
  return { url: `http://127.0.0.1:${server.port}/v1`, stop: () => server.stop(true) };
}

test("providerFor: glob no id do modelo", () => {
  const q = { "gpt-*": "codex", "claude-*": "claude" };
  expect(providerFor("gpt-5.5", q)).toBe("codex");
  expect(providerFor("claude-sonnet-5", q)).toBe("claude");
  expect(providerFor("mistral", q)).toBeNull();
  expect(providerFor("gpt-5.5", {})).toBeNull();
});

test("complete: tool_calls bem-formado + usage + custo estimado", async () => {
  const s = fakeServer(() =>
    Response.json({
      model: "gpt-5.5",
      choices: [
        {
          finish_reason: "tool_calls",
          message: {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: "c1",
                type: "function",
                function: { name: "grep", arguments: '{"pattern":"x"}' },
              },
            ],
          },
        },
      ],
      usage: { prompt_tokens: 352, completion_tokens: 19 },
    }),
  );
  const c = new LLMClient({
    baseUrl: s.url,
    apiKey: "k",
    defaultModel: "gpt-5.5",
    prices: { "gpt-5.5": { input: 1, output: 10 } },
    quotaMap: { "gpt-*": "codex" },
  });
  const r = await c.complete(
    [{ role: "user", content: "oi" }],
    [
      {
        type: "function",
        function: {
          name: "grep",
          description: "d",
          parameters: { type: "object", properties: {} },
        },
      },
    ],
  );
  s.stop();
  expect(r.toolCalls).toEqual([{ id: "c1", name: "grep", arguments: '{"pattern":"x"}' }]);
  expect(r.usage.inputTokens).toBe(352);
  expect(r.usage.costUsd).toBeCloseTo(352e-6 * 1 + 19e-6 * 10);
  expect(r.provider).toBe("codex");
});

test("complete: transmite contexto de trace ao proxy", async () => {
  let headers: Headers | undefined;
  const s = fakeServer((_body, req) => {
    headers = req.headers;
    return Response.json({ choices: [{ message: { content: "ok" } }], usage: {} });
  });
  const c = new LLMClient({ baseUrl: s.url, apiKey: "k", defaultModel: "m" });
  await c.complete([{ role: "user", content: "oi" }], null, null, null, {
    runId: "run-123",
    agent: "reviewer",
    iteration: 4,
  });
  s.stop();
  // id W3C de 32 hex — o mesmo que o LangfuseExporter usa na observação raiz.
  expect(headers?.get("x-langfuse-trace-id")).toBe(langfuseTraceId("run-123"));
  expect(langfuseTraceId("run-123")).toMatch(/^[0-9a-f]{32}$/);
  expect(headers?.get("x-hx-run-id")).toBe("run-123");
  expect(headers?.get("x-hx-agent")).toBe("reviewer");
  expect(headers?.get("x-hx-iteration")).toBe("4");
});

test("H1: em run, X-Langfuse-Trace-Id é langfuseTraceId(runId) e não há X-Hx-Session-Id", async () => {
  let headers: Headers | undefined;
  const s = fakeServer((_body, req) => {
    headers = req.headers;
    return Response.json({ choices: [{ message: { content: "ok" } }], usage: {} });
  });
  const c = new LLMClient({ baseUrl: s.url, apiKey: "k", defaultModel: "m" });
  await c.complete([{ role: "user", content: "oi" }], null, null, null, {
    runId: "run-9",
    agent: "worker",
    iteration: 1,
  });
  s.stop();
  expect(headers?.get("x-langfuse-trace-id")).toBe(langfuseTraceId("run-9"));
  expect(headers?.get("x-hx-session-id")).toBeNull();
});

test("H3: em sessão, trace = langfuseTraceId(sessionId) e X-Hx-Session-Id presente", async () => {
  let headers: Headers | undefined;
  const s = fakeServer((_body, req) => {
    headers = req.headers;
    return Response.json({ choices: [{ message: { content: "ok" } }], usage: {} });
  });
  const c = new LLMClient({ baseUrl: s.url, apiKey: "k", defaultModel: "m" });
  await c.complete([{ role: "user", content: "oi" }], null, null, null, {
    runId: "run-9",
    sessionId: "run-9#2",
    agent: "manager",
    iteration: 0,
  });
  s.stop();
  expect(headers?.get("x-langfuse-trace-id")).toBe(langfuseTraceId("run-9#2"));
  expect(headers?.get("x-hx-run-id")).toBe("run-9");
  expect(headers?.get("x-hx-session-id")).toBe("run-9#2");
});

test("complete: resposta de texto sem tool_calls", async () => {
  const s = fakeServer(() =>
    Response.json({
      choices: [{ finish_reason: "stop", message: { role: "assistant", content: "31 graus" } }],
      usage: { prompt_tokens: 10, completion_tokens: 3 },
    }),
  );
  const c = new LLMClient({ baseUrl: s.url, apiKey: "k", defaultModel: "m" });
  const r = await c.complete([{ role: "user", content: "clima?" }]);
  s.stop();
  expect(r.content).toBe("31 graus");
  expect(r.toolCalls).toEqual([]);
  expect(r.usage.costUsd).toBe(0);
});

test("complete: HTTP 500 vira LLMError", async () => {
  const s = fakeServer(() => new Response("upstream boom", { status: 500 }));
  const c = new LLMClient({ baseUrl: s.url, apiKey: "k", defaultModel: "m" });
  await expect(c.complete([{ role: "user", content: "oi" }])).rejects.toThrow(LLMError);
  s.stop();
});

test("streaming: onChunk recebe deltas e reply final igual", async () => {
  const chunks = [
    JSON.stringify({ choices: [{ delta: { content: "Oi" } }] }),
    JSON.stringify({ choices: [{ delta: { content: " mundo" } }] }),
    JSON.stringify({
      choices: [{ delta: {} }],
      usage: { prompt_tokens: 10, completion_tokens: 3 },
    }),
  ];
  const s = fakeServer(
    () =>
      new Response(`${chunks.map((c) => `data: ${c}`).join("\n\n")}\n\ndata: [DONE]\n\n`, {
        headers: { "Content-Type": "text/event-stream" },
      }),
  );
  const c = new LLMClient({ baseUrl: s.url, apiKey: "k", defaultModel: "gpt-5.5" });
  const got: string[] = [];
  const r = await c.complete([{ role: "user", content: "oi" }], null, null, (d) => got.push(d));
  s.stop();
  expect(got.join("")).toBe("Oi mundo");
  expect(r.content).toBe("Oi mundo");
  expect(r.usage.inputTokens).toBe(10);
  expect(r.usage.outputTokens).toBe(3); // usa o usage real do chunk final, não estima
});

test("streaming: usage:{} vazio ainda estima outputTokens (não é 0)", async () => {
  const s = fakeServer(
    () =>
      new Response(
        `data: ${JSON.stringify({ choices: [{ delta: { content: "abcd".repeat(10) } }], usage: {} })}\n\ndata: [DONE]\n\n`,
        { headers: { "Content-Type": "text/event-stream" } },
      ),
  );
  const c = new LLMClient({ baseUrl: s.url, apiKey: "k", defaultModel: "m" });
  const r = await c.complete([{ role: "user", content: "oi" }], null, null, () => {});
  s.stop();
  expect(r.usage.outputTokens).toBe(10); // {} não conta como "veio usage"
});

test("streaming sem usage estima outputTokens", async () => {
  const s = fakeServer(
    () =>
      new Response(
        `data: ${JSON.stringify({ choices: [{ delta: { content: "abcd".repeat(10) } }] })}\n\ndata: [DONE]\n\n`,
        { headers: { "Content-Type": "text/event-stream" } },
      ),
  );
  const c = new LLMClient({ baseUrl: s.url, apiKey: "k", defaultModel: "m" });
  const r = await c.complete([{ role: "user", content: "oi" }], null, null, () => {});
  s.stop();
  expect(r.usage.outputTokens).toBe(10); // 40 chars / 4
});
