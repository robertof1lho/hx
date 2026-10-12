// ADR-0042: `[model_effort]` — esforço de raciocínio por modelo (glob no id). O cliente envia
// `reasoning_effort` para o modelo de fato chamado (fallback incluso), sem `temperature`, e a
// resposta diz o esforço enviado (null = padrão do provedor). Servidor falso guarda os corpos.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import { LLMClient, effortFor } from "../../src/kernel/llm.ts";

const servers: Array<{ stop(force?: boolean): void }> = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.stop(true);
});

/** Servidor falso: guarda o corpo de cada pedido; `quota` = modelos que devolvem 429. */
function capturing(quota: string[] = []) {
  const bodies: Record<string, unknown>[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const body = (await req.json()) as Record<string, unknown>;
      bodies.push(body);
      if (quota.includes(String(body.model))) {
        return Response.json({ error: { message: "rate limited" } }, { status: 429 });
      }
      return Response.json({
        choices: [{ message: { content: "ok" } }],
        usage: {},
        model: body.model,
      });
    },
  });
  servers.push(server);
  return { baseUrl: `http://127.0.0.1:${server.port}/v1`, bodies };
}

test("sem [model_effort]: corpo sem reasoning_effort, com temperature; effort null", async () => {
  const { baseUrl, bodies } = capturing();
  const c = new LLMClient({ baseUrl, defaultModel: "claude-opus-5-5" });
  const r = await c.complete([{ role: "user", content: "oi" }]);
  expect("reasoning_effort" in bodies[0]!).toBe(false);
  expect(bodies[0]!.temperature).toBe(0);
  expect(r.effort).toBeNull();
});

test("modelo com esforço: envia reasoning_effort e omite temperature; effort na resposta", async () => {
  const { baseUrl, bodies } = capturing();
  const c = new LLMClient({
    baseUrl,
    defaultModel: "claude-opus-5-5",
    modelEffort: { "claude-opus-*": "high" },
  });
  const r = await c.complete([{ role: "user", content: "oi" }]);
  expect(bodies[0]!.reasoning_effort).toBe("high");
  expect("temperature" in bodies[0]!).toBe(false);
  expect(r.effort).toBe("high");
});

test("fallback: cada tentativa leva o esforço do próprio modelo", async () => {
  const { baseUrl, bodies } = capturing(["gpt-5.6-terra"]);
  const c = new LLMClient({
    baseUrl,
    defaultModel: "gpt-5.6-terra",
    fallbackModels: { "gpt-5.6-terra": ["claude-opus-5-5"] },
    modelEffort: { "gpt-*": "xhigh", "claude-*": "medium" },
  });
  const r = await c.complete([{ role: "user", content: "oi" }]);
  expect(bodies.map((b) => [b.model, b.reasoning_effort])).toEqual([
    ["gpt-5.6-terra", "xhigh"],
    ["claude-opus-5-5", "medium"],
  ]);
  expect(r.model).toBe("claude-opus-5-5");
  expect(r.effort).toBe("medium");
});

test("effortFor: primeiro glob que casa vence, na ordem do mapa; sem casamento null", () => {
  const map = { "claude-opus-*": "high", "claude-*": "low" };
  expect(effortFor("claude-opus-5-5", map)).toBe("high");
  expect(effortFor("claude-sonnet-5-5", map)).toBe("low");
  expect(effortFor("gpt-5.5", map)).toBeNull();
});

function configWith(toml: string): string {
  const dir = mkdtempSync(join(tmpdir(), "effort-cfg-"));
  writeFileSync(join(dir, "config.toml"), toml);
  return dir;
}

test("config: [model_effort] carrega na ordem do arquivo", async () => {
  const cfg = await loadConfig(
    configWith('[model_effort]\n"claude-opus-*" = "high"\n"gpt-*" = "medium"\n'),
  );
  expect(Object.entries(cfg.modelEffort)).toEqual([
    ["claude-opus-*", "high"],
    ["gpt-*", "medium"],
  ]);
});

test("config: sem [model_effort] o mapa é vazio", async () => {
  expect((await loadConfig(configWith(""))).modelEffort).toEqual({});
});

test("config: valor fora de none|minimal|low|medium|high|xhigh falha com a seção no erro", async () => {
  await expect(loadConfig(configWith('[model_effort]\n"claude-*" = "max"\n'))).rejects.toThrow(
    /\[model_effort\]/,
  );
});
