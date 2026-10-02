import { expect, test } from "bun:test";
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
