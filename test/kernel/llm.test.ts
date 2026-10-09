// paridade: reference/tests/test_llm_http.py, test_quota.py
import { expect, test } from "bun:test";
import { BudgetExceeded, Spend, defaultBudget } from "../../src/kernel/budget.ts";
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

// SPEC-0013 Q07.5 — timeout de inatividade entre chunks, não teto total.
test("Q07.5: stream com chunk a cada 1 s por 5 s não aborta com timeout 2 s", async () => {
  const enc = new TextEncoder();
  const server = Bun.serve({
    port: 0,
    idleTimeout: 30,
    fetch() {
      const stream = new ReadableStream({
        async start(ctl) {
          for (let i = 0; i < 5; i++) {
            await Bun.sleep(1000);
            const chunk = { choices: [{ delta: { content: `${i}` } }] };
            ctl.enqueue(enc.encode(`data: ${JSON.stringify(chunk)}\n\n`));
          }
          ctl.enqueue(enc.encode("data: [DONE]\n\n"));
          ctl.close();
        },
      });
      return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
    },
  });
  const c = new LLMClient({
    baseUrl: `http://127.0.0.1:${server.port}/v1`,
    apiKey: "k",
    defaultModel: "m",
    timeout: 2000,
  });
  const r = await c.complete([{ role: "user", content: "oi" }], null, null, () => {});
  server.stop(true);
  expect(r.content).toBe("01234");
}, 15_000);

// ADR-0039: o run congelado por `hx pause` volta com o timeout já vencido no meio do streaming;
// a chamada repete uma vez em vez de virar erro fatal.
test("timeout no meio do streaming repete o pedido uma vez", async () => {
  const enc = new TextEncoder();
  let hits = 0;
  const server = Bun.serve({
    port: 0,
    idleTimeout: 30,
    fetch() {
      hits += 1;
      const first = hits === 1;
      const stream = new ReadableStream({
        async start(ctl) {
          const chunk = { choices: [{ delta: { content: "ok" } }] };
          ctl.enqueue(enc.encode(`data: ${JSON.stringify(chunk)}\n\n`));
          if (first) {
            await Bun.sleep(1500); // mudo além do timeout: o cliente aborta
            ctl.close();
            return;
          }
          ctl.enqueue(enc.encode("data: [DONE]\n\n"));
          ctl.close();
        },
      });
      return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
    },
  });
  const events: Record<string, unknown>[] = [];
  const c = new LLMClient({
    baseUrl: `http://127.0.0.1:${server.port}/v1`,
    apiKey: "k",
    defaultModel: "m",
    timeout: 300,
    onEvent: (type, data) => events.push({ type, ...data }),
  });
  const r = await c.complete([{ role: "user", content: "oi" }], null, null, () => {});
  server.stop(true);
  expect(hits).toBe(2);
  expect(r.content).toBe("ok");
  expect(events).toContainEqual(expect.objectContaining({ type: "llm_retry", reason: "timeout" }));
}, 15_000);

function usageServer(usage: Record<string, unknown>) {
  return fakeServer(() => Response.json({ choices: [{ message: { content: "ok" } }], usage }));
}

test("Q06.2: prices do config sobrescreve o catálogo", async () => {
  const s = usageServer({ prompt_tokens: 1_000_000, completion_tokens: 0 });
  const c = new LLMClient({
    baseUrl: s.url,
    apiKey: "k",
    defaultModel: "claude-sonnet-5",
    prices: { "claude-sonnet-5": { input: 99, output: 0 } },
  });
  const r = await c.complete([{ role: "user", content: "oi" }]);
  // sem override, vale o catálogo
  const c2 = new LLMClient({ baseUrl: s.url, apiKey: "k", defaultModel: "claude-sonnet-5" });
  const r2 = await c2.complete([{ role: "user", content: "oi" }]);
  s.stop();
  expect(r.usage.costUsd).toBeCloseTo(99);
  expect(r2.usage.costUsd).toBeCloseTo(2);
  expect(r2.usage.costKnown).toBe(true);
});

test("Q06.4: cached_tokens (streaming e não streaming) chega a Usage com preço próprio", async () => {
  const usage = {
    prompt_tokens: 1_000_000,
    completion_tokens: 0,
    prompt_tokens_details: { cached_tokens: 400_000 },
  };
  const prices = { m: { input: 10, output: 0, cachedInput: 1 } };
  const s = usageServer(usage);
  const c = new LLMClient({ baseUrl: s.url, apiKey: "k", defaultModel: "m", prices });
  const r = await c.complete([{ role: "user", content: "oi" }]);
  s.stop();
  expect(r.usage.cachedInputTokens).toBe(400_000);
  expect(r.usage.costUsd).toBeCloseTo(6.4);

  const enc = new TextEncoder();
  const sse = [
    `data: ${JSON.stringify({ choices: [{ delta: { content: "x" } }] })}`,
    `data: ${JSON.stringify({ choices: [], usage })}`,
    "data: [DONE]",
    "",
  ].join("\n\n");
  const s2 = fakeServer(
    () => new Response(enc.encode(sse), { headers: { "Content-Type": "text/event-stream" } }),
  );
  const c2 = new LLMClient({ baseUrl: s2.url, apiKey: "k", defaultModel: "m", prices });
  const r2 = await c2.complete([{ role: "user", content: "oi" }], null, null, () => {});
  s2.stop();
  expect(r2.usage.cachedInputTokens).toBe(400_000);
  expect(r2.usage.costUsd).toBeCloseTo(6.4);
});

test("Q06.11: criação de cache (streaming e não streaming) chega a Usage e é cobrada pelo preço de criação", async () => {
  const usage = {
    prompt_tokens: 1_000_000,
    completion_tokens: 0,
    prompt_tokens_details: { cached_tokens: 300_000 },
    cache_creation_input_tokens: 200_000,
  };
  const prices = { m: { input: 10, output: 0, cachedInput: 1, cacheCreationInput: 12.5 } };
  const s = usageServer(usage);
  const c = new LLMClient({ baseUrl: s.url, apiKey: "k", defaultModel: "m", prices });
  const r = await c.complete([{ role: "user", content: "oi" }]);
  s.stop();
  expect(r.usage.cacheCreationInputTokens).toBe(200_000);
  expect(r.usage.costUsd).toBeCloseTo(0.3 + 2.5 + 5);

  const enc = new TextEncoder();
  const sse = [
    `data: ${JSON.stringify({ choices: [{ delta: { content: "x" } }] })}`,
    `data: ${JSON.stringify({ choices: [], usage })}`,
    "data: [DONE]",
    "",
  ].join("\n\n");
  const s2 = fakeServer(
    () => new Response(enc.encode(sse), { headers: { "Content-Type": "text/event-stream" } }),
  );
  const c2 = new LLMClient({ baseUrl: s2.url, apiKey: "k", defaultModel: "m", prices });
  const r2 = await c2.complete([{ role: "user", content: "oi" }], null, null, () => {});
  s2.stop();
  expect(r2.usage.cacheCreationInputTokens).toBe(200_000);
  expect(r2.usage.costUsd).toBeCloseTo(0.3 + 2.5 + 5);
});

// Visto no CLIProxy em 2026-10-07 (Claude com cache_control): a escrita de cache vem dentro de
// `prompt_tokens_details`, como `cached_creation_tokens` e `cache_write_tokens`, e o hx a contava como 0.
test("criação de cache no formato do CLIProxy (cached_creation_tokens / cache_write_tokens) é cobrada", async () => {
  const prices = { m: { input: 10, output: 0, cachedInput: 1, cacheCreationInput: 12.5 } };
  for (const details of [
    { cached_tokens: 300_000, cached_creation_tokens: 200_000, cache_write_tokens: 200_000 },
    { cached_tokens: 300_000, cache_write_tokens: 200_000 },
  ]) {
    const s = usageServer({
      prompt_tokens: 1_000_000,
      completion_tokens: 0,
      prompt_tokens_details: details,
    });
    const c = new LLMClient({ baseUrl: s.url, apiKey: "k", defaultModel: "m", prices });
    const r = await c.complete([{ role: "user", content: "oi" }]);
    s.stop();
    expect(r.usage.cacheCreationInputTokens).toBe(200_000);
    expect(r.usage.costUsd).toBeCloseTo(0.3 + 2.5 + 5);
  }
});

test("Q06.13: chamada de modelo precificada soma em spend.usd e em spend.usdEquivalent", async () => {
  const s = usageServer({ prompt_tokens: 1000, completion_tokens: 100 });
  const c = new LLMClient({
    baseUrl: s.url,
    apiKey: "k",
    defaultModel: "claude-haiku-4-5-20251001",
  });
  const spend = new Spend();
  spend.addLlm((await c.complete([{ role: "user", content: "oi" }])).usage);
  s.stop();
  expect(spend.usd).toBeGreaterThan(0);
  expect(spend.toJSON().usdEquivalent).toBe(spend.toJSON().usd);
});

test("Q06.3: modelo sem preço emite cost_unknown uma vez e o spend marca usdKnown false", async () => {
  const s = usageServer({ prompt_tokens: 10, completion_tokens: 1 });
  const events: string[] = [];
  const c = new LLMClient({
    baseUrl: s.url,
    apiKey: "k",
    defaultModel: "modelo-ficticio-sem-preco",
    onEvent: (type) => events.push(type),
  });
  const spend = new Spend();
  for (let i = 0; i < 2; i++) {
    spend.addLlm((await c.complete([{ role: "user", content: "oi" }])).usage);
  }
  s.stop();
  expect(events.filter((t) => t === "cost_unknown")).toHaveLength(1);
  expect(spend.toJSON().usdKnown).toBe(false);
});

test("Q06.5: maxUsd dispara com preço do catálogo (teto $0,001)", async () => {
  const s = usageServer({ prompt_tokens: 1000, completion_tokens: 100 });
  const c = new LLMClient({
    baseUrl: s.url,
    apiKey: "k",
    defaultModel: "claude-haiku-4-5-20251001",
  });
  const spend = new Spend();
  spend.addLlm((await c.complete([{ role: "user", content: "oi" }])).usage);
  s.stop();
  expect(() => spend.check(defaultBudget({ maxUsd: 0.001 }))).toThrow(BudgetExceeded);
});

test("Q17.1: finishReason exposto fora do stream (length; ausente vira null)", async () => {
  const s = fakeServer(() =>
    Response.json({
      choices: [{ finish_reason: "length", message: { role: "assistant", content: "cort" } }],
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    }),
  );
  const c = new LLMClient({ baseUrl: s.url, apiKey: "k", defaultModel: "m" });
  const r = await c.complete([{ role: "user", content: "oi" }]);
  s.stop();
  expect(r.finishReason).toBe("length");

  const s2 = fakeServer(() => Response.json({ choices: [{ message: { content: "x" } }] }));
  const c2 = new LLMClient({ baseUrl: s2.url, apiKey: "k", defaultModel: "m" });
  const r2 = await c2.complete([{ role: "user", content: "oi" }]);
  s2.stop();
  expect(r2.finishReason).toBeNull();
});

test("Q17.1: finishReason exposto em stream (último não nulo vence)", async () => {
  const chunks = [
    JSON.stringify({ choices: [{ delta: { content: "Oi" }, finish_reason: null }] }),
    JSON.stringify({ choices: [{ delta: {}, finish_reason: "length" }] }),
    JSON.stringify({ choices: [], usage: { prompt_tokens: 1, completion_tokens: 1 } }),
  ];
  const s = fakeServer(
    () =>
      new Response(`${chunks.map((c) => `data: ${c}`).join("\n\n")}\n\ndata: [DONE]\n\n`, {
        headers: { "Content-Type": "text/event-stream" },
      }),
  );
  const c = new LLMClient({ baseUrl: s.url, apiKey: "k", defaultModel: "m" });
  const r = await c.complete([{ role: "user", content: "oi" }], null, null, () => {});
  s.stop();
  expect(r.finishReason).toBe("length");
});

// Validação real (2026-10-05): depois de um reboot, o CLIProxy atualizou o catálogo e deixou de
// servir `claude-sonnet-5-5` (400 "unknown provider for model …", code model_not_found). Havia
// fallback configurado para o sonnet-5, mas 400 não caía nele e o run morria na 1ª chamada.
test("MNF.1: modelo que o proxy não conhece cai no fallback; outro 400 continua fatal", async () => {
  const seen: string[] = [];
  const s = fakeServer((body) => {
    const model = (body as { model: string }).model;
    seen.push(model);
    if (model === "novo")
      return Response.json(
        {
          error: {
            message: "unknown provider for model novo",
            type: "invalid_request_error",
            code: "model_not_found",
          },
        },
        { status: 400 },
      );
    return Response.json({
      choices: [{ message: { role: "assistant", content: `ok de ${model}` } }],
    });
  });
  try {
    const events: string[] = [];
    const c = new LLMClient({
      baseUrl: s.url,
      apiKey: "k",
      defaultModel: "novo",
      fallbackModels: { novo: ["estavel"] },
      onEvent: (kind) => events.push(kind),
    });
    const r = await c.complete([{ role: "user", content: "oi" }]);
    expect(r.content).toBe("ok de estavel");
    expect(seen).toEqual(["novo", "estavel"]);
  } finally {
    s.stop();
  }
  const s2 = fakeServer(() =>
    Response.json(
      { error: { message: "bad request: messages vazio", code: "invalid" } },
      { status: 400 },
    ),
  );
  try {
    const c2 = new LLMClient({
      baseUrl: s2.url,
      apiKey: "k",
      defaultModel: "novo",
      fallbackModels: { novo: ["estavel"] },
    });
    await expect(c2.complete([{ role: "user", content: "oi" }])).rejects.toThrow(/400/);
  } finally {
    s2.stop();
  }
});

// Visto no run 20261006T003651-79e48c (observatório F3e, 2026-10-05): o researcher em
// gpt-oss-120b-medium recebeu 400 "stream_options can only be set if stream is true" do proxy —
// o caminho do provedor transforma o pedido em não-streaming e esquece o stream_options. O hx
// mandava os dois juntos (pedido válido), mas a delegação morria sem cair no fallback.
const STREAM_400 = {
  error: {
    code: 400,
    message:
      "[{'type': 'value_error', 'loc': ('body',), 'msg': 'Value error, stream_options can only be set if stream is true'}]",
  },
};

test("stream recusado pelo provedor: repete o MESMO modelo sem streaming e lembra a escolha", async () => {
  const seen: { model: string; stream: boolean }[] = [];
  const s = fakeServer((body) => {
    const b = body as { model: string; stream?: boolean; stream_options?: unknown };
    seen.push({ model: b.model, stream: b.stream === true });
    if (b.stream) return Response.json(STREAM_400, { status: 400 });
    expect(b.stream_options).toBeUndefined();
    return Response.json({
      model: b.model,
      choices: [
        { message: { role: "assistant", content: "resposta inteira" }, finish_reason: "stop" },
      ],
      usage: { prompt_tokens: 3, completion_tokens: 2 },
    });
  });
  try {
    const events: string[] = [];
    const c = new LLMClient({
      baseUrl: s.url,
      apiKey: "k",
      defaultModel: "gpt-oss-120b-medium",
      fallbackModels: { "gpt-oss-120b-medium": ["claude-haiku-4-5-20251001"] },
      onEvent: (kind) => events.push(kind),
    });
    const chunks: string[] = [];
    const r = await c.complete([{ role: "user", content: "oi" }], null, null, (d) =>
      chunks.push(d),
    );
    expect(r.content).toBe("resposta inteira");
    expect(chunks.join("")).toBe("resposta inteira"); // quem pediu stream recebe o texto inteiro
    expect(seen).toEqual([
      { model: "gpt-oss-120b-medium", stream: true },
      { model: "gpt-oss-120b-medium", stream: false },
    ]);
    expect(events).toContain("llm_stream_disabled");
    // segunda chamada: já vai sem streaming, sem a tentativa que falha
    await c.complete([{ role: "user", content: "de novo" }], null, null, () => {});
    expect(seen.at(-1)).toEqual({ model: "gpt-oss-120b-medium", stream: false });
    expect(seen.length).toBe(3);
  } finally {
    s.stop();
  }
});

test("stream recusado e o modelo segue falhando sem stream: cai na cadeia de fallback", async () => {
  const seen: string[] = [];
  const s = fakeServer((body) => {
    const b = body as { model: string; stream?: boolean };
    seen.push(b.model);
    if (b.model === "gpt-oss-120b-medium") return Response.json(STREAM_400, { status: 400 });
    // o haiku aceita streaming: responde em SSE como o proxy de verdade
    const chunks = [
      JSON.stringify({ choices: [{ delta: { content: "haiku respondeu" } }] }),
      JSON.stringify({
        choices: [{ delta: {} }],
        usage: { prompt_tokens: 3, completion_tokens: 2 },
      }),
    ];
    return new Response(`${chunks.map((c) => `data: ${c}`).join("\n\n")}\n\ndata: [DONE]\n\n`, {
      headers: { "Content-Type": "text/event-stream" },
    });
  });
  try {
    const c = new LLMClient({
      baseUrl: s.url,
      apiKey: "k",
      defaultModel: "gpt-oss-120b-medium",
      fallbackModels: { "gpt-oss-120b-medium": ["claude-haiku-4-5-20251001"] },
    });
    const r = await c.complete([{ role: "user", content: "oi" }], null, null, () => {});
    expect(r.content).toBe("haiku respondeu");
    expect(seen).toEqual([
      "gpt-oss-120b-medium",
      "gpt-oss-120b-medium",
      "claude-haiku-4-5-20251001",
    ]);
  } finally {
    s.stop();
  }
});
