import { expect, test } from "bun:test";
// SPEC-0013 Q54: medição por chamada (duração, modelo pedido × servido, cache) e os 400/500
// do proxy vistos no journal do CLIProxy em 2026-10-05.
import { LLMClient } from "../../src/kernel/llm.ts";

type Handler = (body: { model: string; stream?: boolean }) => Response | Promise<Response>;

function fakeProxy(handler: Handler) {
  const seen: string[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const body = (await req.json()) as { model: string; stream?: boolean };
      seen.push(body.model);
      return handler(body);
    },
  });
  return { url: `http://127.0.0.1:${server.port}/v1`, seen, stop: () => server.stop(true) };
}

const unknownModel = (model: string) =>
  Response.json(
    {
      error: {
        message: `unknown provider for model ${model}`,
        type: "invalid_request_error",
        code: "model_not_found",
      },
    },
    { status: 400 },
  );

const ok = (model: string, usage?: Record<string, unknown>) =>
  Response.json({
    model,
    choices: [{ message: { role: "assistant", content: `ok:${model}` }, finish_reason: "stop" }],
    ...(usage ? { usage } : {}),
  });

test("Q54.1: fallback — requestedModel, model servido e evento model_fallback", async () => {
  const s = fakeProxy((b) => (b.model === "novo" ? unknownModel("novo") : ok(b.model)));
  const events: { type: string; data: Record<string, unknown> }[] = [];
  try {
    const c = new LLMClient({
      baseUrl: s.url,
      apiKey: "k",
      defaultModel: "novo",
      fallbackModels: { novo: ["estavel"] },
      onEvent: (type, data) => events.push({ type, data }),
    });
    const r = await c.complete([{ role: "user", content: "oi" }]);
    expect(r.requestedModel).toBe("novo");
    expect(r.model).toBe("estavel");
    expect(r.durationMs).toBeGreaterThanOrEqual(0);
    const fb = events.find((e) => e.type === "model_fallback");
    expect(fb?.data).toMatchObject({ from: "novo", to: "estavel", status: 400 });
    expect(String(fb?.data.detail)).toContain("unknown provider for model novo");
  } finally {
    s.stop();
  }
});

test("Q54.1: sem fallback, requestedModel = model e nenhum model_fallback", async () => {
  const s = fakeProxy((b) => ok(b.model));
  const events: string[] = [];
  try {
    const c = new LLMClient({
      baseUrl: s.url,
      apiKey: "k",
      defaultModel: "m",
      onEvent: (t) => events.push(t),
    });
    const r = await c.complete([{ role: "user", content: "oi" }]);
    expect(r.requestedModel).toBe("m");
    expect(r.model).toBe("m");
    expect(events).not.toContain("model_fallback");
  } finally {
    s.stop();
  }
});

test("Q54.1: streaming — durationMs cobre o corpo inteiro, não só o cabeçalho", async () => {
  const enc = new TextEncoder();
  const s = fakeProxy(
    () =>
      new Response(
        new ReadableStream({
          async start(ctl) {
            ctl.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"a"}}]}\n\n'));
            await Bun.sleep(120);
            ctl.enqueue(
              enc.encode(
                'data: {"choices":[{"delta":{"content":"b"},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":2,"prompt_tokens_details":{"cached_tokens":3}}}\n\ndata: [DONE]\n\n',
              ),
            );
            ctl.close();
          },
        }),
        { headers: { "Content-Type": "text/event-stream" } },
      ),
  );
  try {
    const c = new LLMClient({ baseUrl: s.url, apiKey: "k", defaultModel: "m" });
    const r = await c.complete([{ role: "user", content: "oi" }], null, null, () => {});
    expect(r.content).toBe("ab");
    expect(r.durationMs).toBeGreaterThanOrEqual(110);
    expect(r.usage.cachedInputTokens).toBe(3);
  } finally {
    s.stop();
  }
});

// Journal do CLIProxy, 2026-10-05 09:14–16:55: o refresh de modelos falhou no boot ("startup model
// refresh: fetch failed … keeping current data") e o catálogo não tinha `claude-sonnet-5-5`. Cada
// chamada do hx dava `400 | 1ms` (model_not_found) e logo `200` no fallback `claude-sonnet-5`:
// 196 pares 400→200 no dia. O hx redescobria a cada chamada que o modelo não existia.
test("Q54.2: modelo que o proxy não conhece não é repedido a cada chamada", async () => {
  const s = fakeProxy((b) => (b.model === "novo" ? unknownModel("novo") : ok(b.model)));
  try {
    const c = new LLMClient({
      baseUrl: s.url,
      apiKey: "k",
      defaultModel: "novo",
      fallbackModels: { novo: ["estavel"] },
    });
    const r1 = await c.complete([{ role: "user", content: "1" }]);
    const r2 = await c.complete([{ role: "user", content: "2" }]);
    const r3 = await c.complete([{ role: "user", content: "3" }], null, "novo");
    expect(s.seen).toEqual(["novo", "estavel", "estavel", "estavel"]);
    expect([r1.model, r2.model, r3.model]).toEqual(["estavel", "estavel", "estavel"]);
    expect(r2.requestedModel).toBe("novo");
  } finally {
    s.stop();
  }
});

test("Q54.2: a memória do modelo indisponível expira (o proxy recarrega o catálogo)", async () => {
  let known = false;
  const s = fakeProxy((b) => (b.model === "novo" && !known ? unknownModel("novo") : ok(b.model)));
  let now = 1_000_000;
  try {
    const c = new LLMClient({
      baseUrl: s.url,
      apiKey: "k",
      defaultModel: "novo",
      fallbackModels: { novo: ["estavel"] },
      now: () => now,
    });
    await c.complete([{ role: "user", content: "1" }]);
    known = true;
    now += 16 * 60_000;
    const r = await c.complete([{ role: "user", content: "2" }]);
    expect(r.model).toBe("novo");
    expect(s.seen).toEqual(["novo", "estavel", "novo"]);
  } finally {
    s.stop();
  }
});

// 2026-10-05: a conta do Codex esgotou a cota e o proxy passou a devolver 429
// `usage_limit_reached` para `gpt-5.6-terra`; o revisor pedia o modelo, levava o 429 e caía no
// Sonnet em TODA chamada. A cota volta em horas, não em segundos como o cooldown por credencial.
const quotaExhausted = () =>
  Response.json(
    {
      error: {
        type: "usage_limit_reached",
        message: "The usage limit has been reached",
        resets_in_seconds: 9000,
      },
    },
    { status: 429 },
  );

test("Q60: 429 de cota esgotada não é repedido a cada chamada; a memória expira", async () => {
  let esgotada = true;
  const s = fakeProxy((b) => (b.model === "terra" && esgotada ? quotaExhausted() : ok(b.model)));
  let now = 1_000_000;
  try {
    const c = new LLMClient({
      baseUrl: s.url,
      apiKey: "k",
      defaultModel: "terra",
      fallbackModels: { terra: ["sonnet"] },
      now: () => now,
    });
    await c.complete([{ role: "user", content: "1" }]);
    const r2 = await c.complete([{ role: "user", content: "2" }]);
    expect(r2.model).toBe("sonnet");
    expect(s.seen).toEqual(["terra", "sonnet", "sonnet"]);
    esgotada = false;
    // `resets_in_seconds: 9000` vale: passados 16 min (a janela padrão, sem reset) segue fora
    now += 16 * 60_000;
    expect((await c.complete([{ role: "user", content: "2b" }])).model).toBe("sonnet");
    now += 9000 * 1000;
    const r3 = await c.complete([{ role: "user", content: "3" }]);
    expect(r3.model).toBe("terra");
  } finally {
    s.stop();
  }
});

test("Q60: 429 de rate limit (cooldown curto) segue sem memória", async () => {
  let n = 0;
  const s = fakeProxy((b) => {
    if (b.model !== "terra") return ok(b.model);
    n += 1;
    return n === 1
      ? Response.json({ error: { message: "rate limit exceeded, cooling down" } }, { status: 429 })
      : ok(b.model);
  });
  try {
    const c = new LLMClient({
      baseUrl: s.url,
      apiKey: "k",
      defaultModel: "terra",
      fallbackModels: { terra: ["sonnet"] },
    });
    await c.complete([{ role: "user", content: "1" }]);
    const r2 = await c.complete([{ role: "user", content: "2" }]);
    expect(r2.model).toBe("terra");
    expect(s.seen).toEqual(["terra", "sonnet", "terra"]);
  } finally {
    s.stop();
  }
});

// observatorio-f5a, run 20261005T203037-248ba4: o CLIProxy reescreve nomes de ferramenta em
// aliases aleatórios para o OAuth do Claude e, às vezes, não consegue desfazer na resposta.
test("Q54.4: 500 de alias de ferramenta não restaurado pelo proxy repete a chamada", async () => {
  let n = 0;
  const s = fakeProxy((b) => {
    n += 1;
    if (n === 1)
      return Response.json(
        {
          error: {
            message:
              'restore Claude OAuth tool name from streaming response: cannot restore Claude OAuth MCP tool alias "mcp__economy_require__edit_file_placeholder": no unique request-local match',
            type: "server_error",
            code: "internal_server_error",
          },
        },
        { status: 500 },
      );
    return ok(b.model);
  });
  const events: string[] = [];
  try {
    const c = new LLMClient({
      baseUrl: s.url,
      apiKey: "k",
      defaultModel: "m",
      onEvent: (t) => events.push(t),
      sleep: async () => {},
    });
    const r = await c.complete([{ role: "user", content: "oi" }]);
    expect(r.content).toBe("ok:m");
    expect(s.seen).toEqual(["m", "m"]);
    expect(events).toContain("llm_retry");
  } finally {
    s.stop();
  }
});

test("Q54.4: outro 500 continua sem retry", async () => {
  const s = fakeProxy(() => Response.json({ error: { message: "boom" } }, { status: 500 }));
  try {
    const c = new LLMClient({ baseUrl: s.url, apiKey: "k", defaultModel: "m" });
    await expect(c.complete([{ role: "user", content: "oi" }])).rejects.toThrow(/500/);
    expect(s.seen).toEqual(["m"]);
  } finally {
    s.stop();
  }
});
