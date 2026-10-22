import { expect, test } from "bun:test";
import { CacheAffinity, cachePlan } from "../../src/shim/cache.ts";

const target = { name: "upstream" as const, model: "gpt-5" };

function markedRequest(suffix = "one"): Record<string, unknown> {
  return {
    system: [
      { type: "text", text: "stable instructions", cache_control: { type: "ephemeral" } },
      { type: "text", text: suffix },
    ],
    messages: [{ role: "user", content: "latest request" }],
  };
}

test("hash do prefixo ignora conteúdo posterior ao breakpoint", () => {
  const first = cachePlan(markedRequest("one"));
  const second = cachePlan(markedRequest("two"));
  expect(first.breakpoints).toBe(1);
  expect(first.prefixHash).toBe(second.prefixHash);
});

test("sem cache_control ephemeral não cria prefixo cacheável", () => {
  expect(cachePlan({ system: "instructions", messages: [] })).toEqual({ breakpoints: 0 });
});

test("reconhece breakpoints em tools e blocos de mensagem", () => {
  const plan = cachePlan({
    tools: [{ name: "search", cache_control: { type: "ephemeral" } }],
    messages: [
      {
        role: "user",
        content: [{ type: "text", text: "stable", cache_control: { type: "ephemeral" } }],
      },
    ],
  });
  expect(plan.breakpoints).toBe(2);
  expect(plan.prefixHash).toMatch(/^[a-f0-9]{64}$/);
});

test("um breakpoint de tool inclui as instruções anteriores no digest", () => {
  const request = (system: string) =>
    cachePlan({
      system,
      tools: [{ name: "search", cache_control: { type: "ephemeral" } }],
    });
  expect(request("one").prefixHash).not.toBe(request("two").prefixHash);
});

test("afinidade expira e limita seu mapa de digests", () => {
  let now = 10;
  const affinity = new CacheAffinity({ enabled: true, affinityTtlMs: 5, maxEntries: 1 }, () => now);
  const plan = cachePlan(markedRequest());
  expect(affinity.lookup(plan.prefixHash)).toEqual({ status: "miss" });
  affinity.remember(plan.prefixHash, target);
  expect(affinity.lookup(plan.prefixHash)).toEqual({ status: "hit", target: "upstream:gpt-5" });
  now += 5;
  expect(affinity.lookup(plan.prefixHash)).toEqual({ status: "miss" });
});

test("afinidade desligada não armazena entradas", () => {
  const affinity = new CacheAffinity({ enabled: false, affinityTtlMs: 5, maxEntries: 1 });
  const plan = cachePlan(markedRequest());
  affinity.remember(plan.prefixHash, target);
  expect(affinity.lookup(plan.prefixHash)).toEqual({ status: "disabled" });
});
