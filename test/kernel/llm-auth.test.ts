// SPEC-0014 G5 (D6): cabeçalho de autenticação configurável, `extra_headers` e chave vazia sem
// cabeçalho — nas chamadas de chat e no `/models` do preflight, com servidor falso.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import { LLMClient, authHeaders } from "../../src/kernel/llm.ts";
import { preflight } from "../../src/kernel/preflight.ts";

const servers: Array<{ stop(force?: boolean): void }> = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.stop(true);
});

/** Servidor falso que guarda os cabeçalhos de cada pedido. */
function capturing() {
  const seen: Headers[] = [];
  const server = Bun.serve({
    port: 0,
    fetch(req) {
      seen.push(req.headers);
      if (new URL(req.url).pathname.endsWith("/models")) {
        return Response.json({ data: [{ id: "m" }] });
      }
      return Response.json({ choices: [{ message: { content: "ok" } }], usage: {} });
    },
  });
  servers.push(server);
  return { baseUrl: `http://127.0.0.1:${server.port}/v1`, seen };
}

test("G5: auth_header = x-api-key envia x-api-key: <chave> e nenhum Authorization", async () => {
  const { baseUrl, seen } = capturing();
  const c = new LLMClient({
    baseUrl,
    apiKey: "segredo",
    defaultModel: "m",
    authHeader: "x-api-key",
  });
  await c.complete([{ role: "user", content: "oi" }]);
  expect(seen[0]?.get("x-api-key")).toBe("segredo");
  expect(seen[0]?.get("authorization")).toBeNull();
});

test("G5: padrão continua Authorization: Bearer <chave>", async () => {
  const { baseUrl, seen } = capturing();
  const c = new LLMClient({ baseUrl, apiKey: "segredo", defaultModel: "m" });
  await c.complete([{ role: "user", content: "oi" }]);
  expect(seen[0]?.get("authorization")).toBe("Bearer segredo");
});

test("G5: extra_headers são enviados e não sobrescrevem a autenticação", async () => {
  const { baseUrl, seen } = capturing();
  const c = new LLMClient({
    baseUrl,
    apiKey: "segredo",
    defaultModel: "m",
    extraHeaders: { "HTTP-Referer": "https://hx.local", "X-Title": "hx", Authorization: "x" },
  });
  await c.complete([{ role: "user", content: "oi" }]);
  expect(seen[0]?.get("http-referer")).toBe("https://hx.local");
  expect(seen[0]?.get("x-title")).toBe("hx");
  expect(seen[0]?.get("authorization")).toBe("Bearer segredo");
  expect(seen[0]?.get("content-type")).toBe("application/json");
});

test("G5: chave vazia não envia cabeçalho de autenticação (nem `Bearer ` vazio)", async () => {
  const { baseUrl, seen } = capturing();
  await new LLMClient({ baseUrl, apiKey: "", defaultModel: "m" }).complete([
    { role: "user", content: "oi" },
  ]);
  await new LLMClient({ baseUrl, apiKey: "", defaultModel: "m", authHeader: "x-api-key" }).complete(
    [{ role: "user", content: "oi" }],
  );
  for (const h of seen) {
    expect(h.get("authorization")).toBeNull();
    expect(h.get("x-api-key")).toBeNull();
  }
  expect(authHeaders("", "bearer", { "X-Title": "hx" })).toEqual({ "X-Title": "hx" });
});

test("G5: o preflight usa o mesmo cabeçalho configurado no /models", async () => {
  const { baseUrl, seen } = capturing();
  const r = await preflight({
    baseUrl,
    apiKey: "segredo",
    apiKeyEnv: "HX_PROXY_KEY",
    authHeader: "x-api-key",
    extraHeaders: { "X-Title": "hx" },
    env: {},
  });
  expect(r.ok).toBe(true);
  expect(seen[0]?.get("x-api-key")).toBe("segredo");
  expect(seen[0]?.get("authorization")).toBeNull();
  expect(seen[0]?.get("x-title")).toBe("hx");
});

test("G5: [llm] auth_header e extra_headers são lidos da config; valor inválido é recusado", async () => {
  const d = mkdtempSync(join(tmpdir(), "hx-g5-"));
  writeFileSync(
    join(d, "config.toml"),
    '[llm]\nauth_header = "X-API-Key"\n[llm.extra_headers]\n"X-Title" = "hx"\n',
  );
  const cfg = await loadConfig(d);
  expect(cfg.llm.authHeader).toBe("x-api-key");
  expect(cfg.llm.extraHeaders).toEqual({ "X-Title": "hx" });

  const padrao = mkdtempSync(join(tmpdir(), "hx-g5-"));
  expect((await loadConfig(padrao)).llm).toMatchObject({ authHeader: "bearer", extraHeaders: {} });

  const ruim = mkdtempSync(join(tmpdir(), "hx-g5-"));
  writeFileSync(join(ruim, "config.toml"), '[llm]\nauth_header = "x api key"\n');
  await expect(loadConfig(ruim)).rejects.toThrow(/\[llm\]\.auth_header/);
});
