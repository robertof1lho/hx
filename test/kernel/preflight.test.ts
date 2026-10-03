import { afterEach, expect, test } from "bun:test";
import { preflight } from "../../src/kernel/preflight.ts";

const servers: Array<{ stop(force?: boolean): void }> = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.stop(true);
});

function fakeProxy(status: number) {
  const hits = { models: 0, chat: 0 };
  const server = Bun.serve({
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      if (path.endsWith("/chat/completions")) hits.chat += 1;
      if (path.endsWith("/models")) hits.models += 1;
      return new Response(JSON.stringify({ data: [] }), { status });
    },
  });
  servers.push(server);
  return { baseUrl: `http://127.0.0.1:${server.port}/v1`, hits };
}

test("Q08.2: preflight classifica 401 como config com mensagem acionável", async () => {
  const { baseUrl } = fakeProxy(401);
  const r = await preflight({ baseUrl, apiKey: "x", apiKeyEnv: "HX_PROXY_KEY", env: {} });
  expect(r.ok).toBe(false);
  if (r.ok) return;
  expect(r.failureClass).toBe("config");
  expect(r.message).toContain("HX_PROXY_KEY");
});

test("Q08.2: preflight classifica ECONNREFUSED como provider com mensagem acionável", async () => {
  const { baseUrl } = fakeProxy(200);
  for (const s of servers.splice(0)) s.stop(true);
  const r = await preflight({ baseUrl, apiKey: "x", apiKeyEnv: "HX_PROXY_KEY", env: {} });
  expect(r.ok).toBe(false);
  if (r.ok) return;
  expect(r.failureClass).toBe("provider");
  expect(r.message).toContain(baseUrl);
});

test("Q08.3: preflight faz 0 chamadas a chat/completions", async () => {
  const { baseUrl, hits } = fakeProxy(200);
  const r = await preflight({ baseUrl, apiKey: "x", apiKeyEnv: "HX_PROXY_KEY", env: {} });
  expect(r.ok).toBe(true);
  expect(hits).toEqual({ models: 1, chat: 0 });
});

test("Q08.5: HX_NO_PREFLIGHT=1 pula o preflight", async () => {
  const { baseUrl, hits } = fakeProxy(401);
  const r = await preflight({
    baseUrl,
    apiKey: "x",
    apiKeyEnv: "HX_PROXY_KEY",
    env: { HX_NO_PREFLIGHT: "1" },
  });
  expect(r).toEqual({ ok: true, skipped: true });
  expect(hits.models).toBe(0);
});
