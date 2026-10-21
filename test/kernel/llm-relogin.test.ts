// ADR-0045: login de assinatura vencido no CLIProxy vira uma ação — `hx proxy login <provedor>` —
// no erro do run e na sonda do `hx doctor`, sem repetir com backoff (esperar não traz o login).
import { afterEach, expect, test } from "bun:test";
import { probeText } from "../../src/cli-commands/doctor-models.ts";
import { loginExpired, reloginCommand } from "../../src/kernel/cooldown.ts";
import { LLMClient, LLMError } from "../../src/kernel/llm.ts";
import { probeModel } from "../../src/kernel/model-probe.ts";

const AUTH_UNAVAILABLE = JSON.stringify({
  error: {
    message: "auth_unavailable: no auth available",
    type: "server_error",
    code: "auth_unavailable",
  },
});

const servers: Array<{ stop(force?: boolean): void }> = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.stop(true);
});

function proxy(status: number, body: string) {
  let calls = 0;
  const server = Bun.serve({
    port: 0,
    fetch() {
      calls++;
      return new Response(body, { status, headers: { "content-type": "application/json" } });
    },
  });
  servers.push(server);
  return { baseUrl: `http://127.0.0.1:${server.port}/v1`, calls: () => calls };
}

test("reconhece login vencido e não a chave errada do proxy", () => {
  expect(loginExpired(503, AUTH_UNAVAILABLE)).toBe(true);
  expect(loginExpired(401, '{"error":{"message":"OAuth token has expired"}}')).toBe(true);
  expect(loginExpired(401, '{"error":{"message":"invalid API key"}}')).toBe(false);
  expect(loginExpired(503, '{"error":{"message":"upstream overloaded"}}')).toBe(false);
});

test("o comando segue a família do modelo", () => {
  expect(reloginCommand("claude-opus-5-5")).toBe("hx proxy login claude");
  expect(reloginCommand("gpt-5.5")).toBe("hx proxy login openai");
  expect(reloginCommand("gemini-3-pro")).toBe("hx proxy login gemini");
  expect(reloginCommand("qwen3-coder")).toBe("hx proxy login");
});

test("run: 503 auth_unavailable falha sem backoff, com o comando, e deixa o fallback tentar", async () => {
  const p = proxy(503, AUTH_UNAVAILABLE);
  const c = new LLMClient({
    baseUrl: p.baseUrl,
    apiKey: "k",
    defaultModel: "claude-opus-5-5",
    sleep: async () => {},
  });
  const e = await c.complete([{ role: "user", content: "oi" }]).catch((x: unknown) => x);
  expect(e).toBeInstanceOf(LLMError);
  const err = e as LLMError;
  expect(err.message).toContain("run `hx proxy login claude`");
  expect(err.operatorMessage).toContain("rode `hx proxy login claude`");
  expect(err.fallbackable).toBe(true);
  expect(p.calls()).toBe(1);
});

test("doctor: a sonda diz 'sem login' com o comando", async () => {
  const p = proxy(503, AUTH_UNAVAILABLE);
  const probe = await probeModel({ baseUrl: p.baseUrl, apiKey: "k" }, "gpt-5.5");
  expect(probe.status).toBe("sem login");
  expect(probeText(probe)).toBe("login da conta venceu no CLIProxy — rode `hx proxy login openai`");
});
