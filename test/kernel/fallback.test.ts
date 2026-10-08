import { expect, test } from "bun:test";
import { fallbackOrder } from "../../src/kernel/fallback.ts";
import { LLMClient, LLMError } from "../../src/kernel/llm.ts";

// Achado no hx run --ui paralelo (2026-10-02): com o proxy saturado, uma chamada
// passava do timeout e o run inteiro morria em halted_llm_error. Timeout/conexão
// agora: 1 retry no mesmo modelo, depois a cadeia de fallback, depois propaga.
function slowServer(plan: ("hang" | "ok")[]) {
  const seen: string[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const body = (await req.json()) as { model: string };
      seen.push(body.model);
      const step = plan[seen.length - 1] ?? plan[plan.length - 1];
      if (step === "hang") await Bun.sleep(400);
      return Response.json({ choices: [{ message: { content: `ok:${body.model}` } }] });
    },
  });
  return { url: `http://127.0.0.1:${server.port}/v1`, seen, stop: () => server.stop(true) };
}

test("timeout: repete uma vez no mesmo modelo e segue se a 2ª responde", async () => {
  const s = slowServer(["hang", "ok"]);
  const c = new LLMClient({ baseUrl: s.url, apiKey: "k", defaultModel: "a", timeout: 150 });
  const r = await c.complete([{ role: "user", content: "oi" }]);
  s.stop();
  expect(s.seen).toEqual(["a", "a"]);
  expect(r.content).toBe("ok:a");
});

test("timeout: depois do retry, cai na cadeia de fallback", async () => {
  const s = slowServer(["hang", "hang", "ok"]);
  const c = new LLMClient({
    baseUrl: s.url,
    apiKey: "k",
    defaultModel: "a",
    fallbackModels: { a: ["b"] },
    timeout: 150,
  });
  const r = await c.complete([{ role: "user", content: "oi" }]);
  s.stop();
  expect(s.seen).toEqual(["a", "a", "b"]);
  expect(r.model).toBe("b");
});

test("timeout: sem fallback, propaga LLMError depois do retry", async () => {
  const s = slowServer(["hang"]);
  const c = new LLMClient({ baseUrl: s.url, apiKey: "k", defaultModel: "a", timeout: 150 });
  await expect(c.complete([{ role: "user", content: "oi" }])).rejects.toBeInstanceOf(LLMError);
  s.stop();
  expect(s.seen).toEqual(["a", "a"]);
});

interface CompletionRequest {
  model: string;
}

function fakeServer(handlers: ((body: CompletionRequest) => Response)[]) {
  let callCount = 0;
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const handler = handlers[callCount++] ?? handlers[handlers.length - 1];
      return handler!((await req.json()) as CompletionRequest);
    },
  });
  return { url: `http://127.0.0.1:${server.port}/v1`, stop: () => server.stop(true) };
}

test("fallback: tenta outro modelo após 429", async () => {
  const s = fakeServer([
    () => new Response("cooldown", { status: 429 }),
    (body) => {
      expect(body.model).toBe("claude-fallback");
      return Response.json({ choices: [{ message: { content: "ok" } }] });
    },
  ]);
  const c = new LLMClient({
    baseUrl: s.url,
    apiKey: "k",
    defaultModel: "claude-main",
    fallbackModels: ["claude-fallback"],
  });
  const r = await c.complete([{ role: "user", content: "oi" }]);
  s.stop();
  expect(r.content).toBe("ok");
});

test("fallback: a resposta diz qual modelo respondeu de fato", async () => {
  const s = fakeServer([
    () => new Response("cooldown", { status: 429 }),
    () => Response.json({ choices: [{ message: { content: "ok" } }] }),
  ]);
  const c = new LLMClient({
    baseUrl: s.url,
    apiKey: "k",
    defaultModel: "claude-main",
    fallbackModels: { "claude-main": ["claude-fallback"] },
  });
  const r = await c.complete([{ role: "user", content: "oi" }]);
  s.stop();
  expect(r.model).toBe("claude-fallback");
});

test("fallback: cadeia esgotada propaga o 429 com status", async () => {
  const seen: string[] = [];
  const s = fakeServer([
    (body) => {
      seen.push(body.model);
      return new Response("cooldown", { status: 429 });
    },
  ]);
  // a → b → a: o ciclo não pode virar loop infinito.
  const c = new LLMClient({
    baseUrl: s.url,
    apiKey: "k",
    defaultModel: "a",
    fallbackModels: { a: ["b"], b: ["a"] },
  });
  const err = await c.complete([{ role: "user", content: "oi" }]).catch((e: unknown) => e);
  s.stop();
  expect(err).toBeInstanceOf(LLMError);
  expect((err as LLMError).status).toBe(429);
  expect(seen).toEqual(["a", "b"]);
});

test("fallback: o contexto de trace segue em cada tentativa", async () => {
  const runIds: (string | null)[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      runIds.push(req.headers.get("x-hx-run-id"));
      return runIds.length === 1
        ? new Response("cooldown", { status: 429 })
        : Response.json({ choices: [{ message: { content: "ok" } }] });
    },
  });
  const c = new LLMClient({
    baseUrl: `http://127.0.0.1:${server.port}/v1`,
    apiKey: "k",
    defaultModel: "a",
    fallbackModels: { a: ["b"] },
  });
  await c.complete([{ role: "user", content: "oi" }], null, null, null, {
    runId: "r1",
    agent: "main",
    iteration: 1,
  });
  server.stop(true);
  expect(runIds).toEqual(["r1", "r1"]);
});

test("fallback: não tenta se o erro não for 429", async () => {
  const s = fakeServer([() => new Response("boom", { status: 500 })]);
  const c = new LLMClient({
    baseUrl: s.url,
    apiKey: "k",
    defaultModel: "m",
    fallbackModels: ["f"],
  });
  await expect(c.complete([{ role: "user", content: "oi" }])).rejects.toThrow(/HTTP 500/);
  s.stop();
});

// SPEC-0013 Q07 — 5xx com backoff, retry-after, sem retry em 4xx, espera abortável.
function statusServer(plan: (number | "ok")[], headers: Record<string, string> = {}) {
  const seen: string[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const body = (await req.json()) as { model: string };
      seen.push(body.model);
      const step = plan[seen.length - 1] ?? plan[plan.length - 1];
      if (step === "ok")
        return Response.json({ choices: [{ message: { content: `ok:${body.model}` } }] });
      return new Response("indisponível", { status: step, headers });
    },
  });
  return { url: `http://127.0.0.1:${server.port}/v1`, seen, stop: () => server.stop(true) };
}

function fakeClock() {
  const waits: number[] = [];
  return {
    waits,
    sleep: async (ms: number) => {
      waits.push(ms);
    },
  };
}

test("Q07.1: 503, 503, 200 → completa com 2 eventos llm_retry", async () => {
  const s = statusServer([503, 503, "ok"]);
  const clock = fakeClock();
  const events: { type: string; data: Record<string, unknown> }[] = [];
  const c = new LLMClient({
    baseUrl: s.url,
    apiKey: "k",
    defaultModel: "a",
    sleep: clock.sleep,
    onEvent: (type, data) => events.push({ type, data }),
  });
  const r = await c.complete([{ role: "user", content: "oi" }]);
  s.stop();
  expect(r.content).toBe("ok:a");
  expect(events.filter((e) => e.type === "llm_retry")).toHaveLength(2);
  expect(events[0]?.data.status).toBe(503);
});

test("Q07.2: 503 persistente no modelo A leva ao fallback B", async () => {
  const s = statusServer([503, 503, 503, "ok"]);
  const c = new LLMClient({
    baseUrl: s.url,
    apiKey: "k",
    defaultModel: "a",
    fallbackModels: { a: ["b"] },
    sleep: fakeClock().sleep,
  });
  const r = await c.complete([{ role: "user", content: "oi" }]);
  s.stop();
  expect(s.seen).toEqual(["a", "a", "a", "b"]);
  expect(r.model).toBe("b");
});

test("Q07.3: retry-after e retry-after-ms respeitados, teto 60 s", async () => {
  const cases: [Record<string, string>, number][] = [
    [{ "retry-after": "7" }, 7000],
    [{ "retry-after-ms": "1234" }, 1234],
    [{ "retry-after": "3600" }, 60_000],
  ];
  for (const [headers, expected] of cases) {
    const s = statusServer([503, "ok"], headers);
    const clock = fakeClock();
    const c = new LLMClient({ baseUrl: s.url, apiKey: "k", defaultModel: "a", sleep: clock.sleep });
    await c.complete([{ role: "user", content: "oi" }]);
    s.stop();
    expect(clock.waits).toEqual([expected]);
  }
  // sem cabeçalho: backoff exponencial, nunca acima do teto
  const s = statusServer([503, 503, "ok"]);
  const clock = fakeClock();
  const c = new LLMClient({ baseUrl: s.url, apiKey: "k", defaultModel: "a", sleep: clock.sleep });
  await c.complete([{ role: "user", content: "oi" }]);
  s.stop();
  expect(clock.waits).toHaveLength(2);
  for (const w of clock.waits) expect(w).toBeLessThanOrEqual(60_000);
  expect(clock.waits[1] ?? 0).toBeGreaterThan((clock.waits[0] ?? 0) * 1.2);
});

test("Q07.4: 400/401/403/404 fazem exatamente 1 chamada", async () => {
  for (const status of [400, 401, 403, 404]) {
    const s = statusServer([status]);
    const c = new LLMClient({
      baseUrl: s.url,
      apiKey: "k",
      defaultModel: "a",
      fallbackModels: { a: ["b"] },
      sleep: fakeClock().sleep,
    });
    const err = await c.complete([{ role: "user", content: "oi" }]).catch((e: unknown) => e);
    s.stop();
    expect(s.seen).toEqual(["a"]);
    expect((err as LLMError).status).toBe(status);
    if (status === 401 || status === 403) {
      expect((err as LLMError).message).toMatch(/CLIProxy|HX_PROXY_KEY/);
    }
  }
});

test("Q07.6: abort durante o backoff interrompe a espera", async () => {
  const s = statusServer([503, "ok"], { "retry-after": "30" });
  const c = new LLMClient({ baseUrl: s.url, apiKey: "k", defaultModel: "a" });
  const ctl = new AbortController();
  const t0 = Date.now();
  setTimeout(() => ctl.abort(), 100);
  const err = await c
    .complete([{ role: "user", content: "oi" }], null, null, null, undefined, ctl.signal)
    .catch((e: unknown) => e);
  s.stop();
  expect(err).toBeInstanceOf(LLMError);
  expect(Date.now() - t0).toBeLessThan(2000);
  expect(s.seen).toEqual(["a"]);
});

// Cadeia com mais de uma alternativa: `a = [b, c]` é uma lista ordenada. Antes, a falha de `b`
// consultava só a cadeia de `b` e propagava sem tentar `c` — a reserva da reserva do `main`
// (claude-sonnet-5-5 → claude-sonnet-5 → haiku) nunca era tentada.
test("fallback: a lista do modelo pedido segue em ordem quando a alternativa também falha", async () => {
  const seen: string[] = [];
  const s = fakeServer([
    (body) => {
      seen.push(body.model);
      if (body.model === "c") return Response.json({ choices: [{ message: { content: "ok" } }] });
      return new Response("cooldown", { status: 429 });
    },
  ]);
  const c = new LLMClient({
    baseUrl: s.url,
    apiKey: "k",
    defaultModel: "a",
    fallbackModels: { a: ["b", "c"], b: ["z"] },
  });
  const r = await c.complete([{ role: "user", content: "oi" }]);
  s.stop();
  expect(r.model).toBe("c");
  // a lista do pedido vem antes da cadeia própria da alternativa
  expect(seen).toEqual(["a", "b", "c"]);
});

test("fallbackOrder espelha a ordem que o LLMClient tenta com tudo falhando", async () => {
  const chains = { a: ["b", "c"], b: ["z"], c: ["x", "a"], x: ["y"] };
  const seen: string[] = [];
  const s = fakeServer([
    (body) => {
      seen.push(body.model);
      return new Response("cooldown", { status: 429 });
    },
  ]);
  const c = new LLMClient({
    baseUrl: s.url,
    apiKey: "k",
    defaultModel: "a",
    fallbackModels: chains,
  });
  await c.complete([{ role: "user", content: "oi" }]).catch(() => undefined);
  s.stop();
  // esgotada a lista do pedido, segue a cadeia própria do último que falhou
  expect(seen).toEqual(["a", "b", "c", "x", "y"]);
  expect(fallbackOrder("a", chains)).toEqual(seen);
});
