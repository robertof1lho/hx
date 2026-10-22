// ADR-0046: o shim, agora dentro do hx, sobe por `startShim` e atende as duas portas da frente —
// `/openai/v1` (o hx, com `Bearer $HX_PROXY_KEY`) e `/v1/messages` (o Claude Code) — sobre um
// upstream OpenAI falso.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ShimServer, envFromFile, startShim } from "../../src/shim/server.ts";

const port = () => 20_000 + Math.floor(Math.random() * 20_000);
let upstream: ReturnType<typeof Bun.serve>;
let shim: ShimServer;
let base = "";
const seen: { auth: string | null; model: unknown }[] = [];

beforeAll(async () => {
  upstream = Bun.serve({
    port: port(),
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/v1/models")
        return Response.json({
          object: "list",
          data: [{ id: "claude-sonnet-5", object: "model" }],
        });
      if (url.pathname === "/v1/chat/completions") {
        const body = (await req.json()) as { model?: unknown };
        seen.push({ auth: req.headers.get("authorization"), model: body.model });
        return Response.json({
          id: "x",
          object: "chat.completion",
          model: body.model,
          choices: [
            { index: 0, message: { role: "assistant", content: "oi" }, finish_reason: "stop" },
          ],
          usage: { prompt_tokens: 3, completion_tokens: 1 },
        });
      }
      return new Response("nope", { status: 404 });
    },
  });
  const dir = mkdtempSync(join(tmpdir(), "hx-shim-"));
  const shimPort = port();
  const config = join(dir, "shim.toml");
  writeFileSync(
    config,
    `[upstream]\nbase_url = "http://127.0.0.1:${upstream.port}/v1"\napi_key_env = "CLIPROXY_KEY"\n\n[server]\nport = ${shimPort}\nhost = "127.0.0.1"\n`,
  );
  shim = await startShim({
    configPath: config,
    env: { HX_PROXY_KEY: "chave-hx", CLIPROXY_KEY: "chave-upstream" },
    stateDir: dir,
    log: () => {},
  });
  base = `http://127.0.0.1:${shim.port}`;
});

afterAll(() => {
  shim?.stop();
  upstream?.stop(true);
});

test("/openai/v1 exige a chave do hx", async () => {
  const r = await fetch(`${base}/openai/v1/models`);
  expect(r.status).toBe(401);
});

test("/openai/v1/models lista o catálogo do upstream", async () => {
  const r = await fetch(`${base}/openai/v1/models`, {
    headers: { authorization: "Bearer chave-hx" },
  });
  expect(r.status).toBe(200);
  const j = (await r.json()) as { data: { id: string }[] };
  expect(j.data.map((m) => m.id)).toContain("claude-sonnet-5");
});

test("/openai/v1/chat/completions repassa ao upstream com a chave dele", async () => {
  const r = await fetch(`${base}/openai/v1/chat/completions`, {
    method: "POST",
    headers: { authorization: "Bearer chave-hx", "content-type": "application/json" },
    body: JSON.stringify({ model: "claude-sonnet-5", messages: [{ role: "user", content: "oi" }] }),
  });
  expect(r.status).toBe(200);
  expect(seen.at(-1)).toEqual({ auth: "Bearer chave-upstream", model: "claude-sonnet-5" });
});

test("/v1/messages traduz Anthropic → OpenAI → Anthropic", async () => {
  const r = await fetch(`${base}/v1/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", "anthropic-version": "2023-06-01" },
    body: JSON.stringify({
      model: "claude-sonnet-5",
      max_tokens: 16,
      messages: [{ role: "user", content: "diga oi" }],
    }),
  });
  expect(r.status).toBe(200);
  const j = (await r.json()) as { type: string; content: { type: string; text: string }[] };
  expect(j.type).toBe("message");
  expect(j.content[0]?.text).toBe("oi");
});

test("envFromFile lê KEY=valor e, por cima do ambiente, vence o shell", () => {
  const dir = mkdtempSync(join(tmpdir(), "hx-shim-env-"));
  const path = join(dir, "shim.env");
  writeFileSync(path, "A_KEY=do-arquivo\nB_KEY=do-arquivo\n# comentário\n");
  const shell: Record<string, string> = { A_KEY: "do-shell", C_KEY: "só-shell" };
  expect({ ...shell, ...envFromFile(path) }).toEqual({
    A_KEY: "do-arquivo",
    B_KEY: "do-arquivo",
    C_KEY: "só-shell",
  });
  expect(envFromFile(join(dir, "nao-existe"))).toEqual({});
});
