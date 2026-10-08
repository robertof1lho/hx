import { expect, test } from "bun:test";
import {
  ModelRouter,
  PRICE_CATALOG,
  PRICE_CATALOG_DATE,
  costFor,
  priceFor,
  selectExecutorModel,
  unpricedModels,
} from "../../src/kernel/models.ts";

const router = new ModelRouter({
  catalog: [
    { id: "fast", tier: "fast", coding: true, review: false, contextWindow: 8_000 },
    { id: "balanced", tier: "balanced", coding: true, review: false, contextWindow: 32_000 },
    { id: "strong", tier: "strong", coding: true, review: true, contextWindow: 128_000 },
  ],
  pools: { executor: ["fast", "balanced", "strong"], reviewer: ["strong"] },
  fallbackModels: { fast: ["balanced"] },
});

test("seleciona o modelo mais barato elegível pelo perfil", () => {
  expect(
    router.select({
      role: "executor",
      complexity: "medium",
      risk: "low",
      needsCoding: true,
      contextTokens: 10_000,
    }),
  ).toEqual({ model: "balanced", fallbacks: [], reason: "executor:balanced" });
});

test("respeita modelo explícito e seus fallbacks", () => {
  expect(
    router.select({
      role: "executor",
      complexity: "high",
      risk: "high",
      needsCoding: true,
      contextTokens: 100,
      preferredModel: "fast",
    }),
  ).toEqual({ model: "fast", fallbacks: ["balanced"], reason: "explicit_model" });
});

test("falha sem candidato que cumpra o pool", () => {
  expect(() =>
    router.select({
      role: "reviewer",
      complexity: "low",
      risk: "low",
      needsCoding: false,
      contextTokens: 200_000,
    }),
  ).toThrow("nenhum modelo elegível");
});

test("selectExecutorModel: sem [model_pools].executor, nada muda (null)", () => {
  expect(
    selectExecutorModel({
      models: { main: "gpt-5.5" },
      modelPools: {},
      modelCatalog: {},
      fallbackModels: {},
    }),
  ).toBeNull();
});

test("selectExecutorModel: com pool, escolhe pelo catálogo e traz os fallbacks", () => {
  const sel = selectExecutorModel({
    models: { main: "gpt-5.5" },
    modelPools: { executor: ["sem-codigo", "claude-sonnet-5"] },
    modelCatalog: { "sem-codigo": { coding: false }, "claude-sonnet-5": { tier: "strong" } },
    fallbackModels: { "claude-sonnet-5": ["gpt-5.5"] },
  });
  expect(sel).toEqual({
    model: "claude-sonnet-5",
    fallbacks: ["gpt-5.5"],
    reason: "executor:fast",
  });
});

test("Q06.1: 1M tokens de entrada no catálogo dão o USD esperado; tabela datada", () => {
  expect(PRICE_CATALOG_DATE).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(PRICE_CATALOG["claude-sonnet-5"]).toBeDefined();
  const p = priceFor("claude-sonnet-5", {});
  expect(p).toBeDefined();
  if (p) expect(costFor(p, 1_000_000, 0, 0)).toBeCloseTo(2);
  expect(priceFor("nao-existe", {})).toBeUndefined();
  expect(unpricedModels(["claude-sonnet-5", "nao-existe"], {})).toEqual(["nao-existe"]);
});

test("catálogo 2026-10-08: opus-5 e gemini-3.1-flash-lite com o preço público; sonnet-5-5 lê cache a 0,05×", () => {
  expect(PRICE_CATALOG["claude-opus-5"]).toEqual({
    input: 5,
    output: 25,
    cachedInput: 0.5,
    cacheCreationInput: 6.25,
  });
  expect(PRICE_CATALOG["gemini-3.1-flash-lite"]).toEqual({
    input: 0.25,
    output: 1.5,
    cachedInput: 0.025,
  });
  expect(PRICE_CATALOG["claude-sonnet-5-5"]?.cachedInput).toBe(0.1);
});

test("Q06.12: criação de cache cobra o preço próprio; sem preço próprio, cobra como entrada", () => {
  const p = { input: 10, output: 0, cachedInput: 1, cacheCreationInput: 12.5 };
  // 1M de entrada: 300k lidos do cache, 200k escritos no cache, 500k comuns.
  expect(costFor(p, 1_000_000, 0, 300_000, 200_000)).toBeCloseTo(0.3 + 2.5 + 5);
  const semCriacao = { input: 10, output: 0, cachedInput: 1 };
  expect(costFor(semCriacao, 1_000_000, 0, 300_000, 200_000)).toBeCloseTo(0.3 + 2 + 5);
  // cache lido + criado nunca passa da entrada total
  expect(costFor(p, 100, 0, 80, 80)).toBeCloseTo((80 * 1 + 20 * 12.5) / 1_000_000);
  const sonnet = priceFor("claude-sonnet-5", {});
  expect(sonnet?.cacheCreationInput).toBeCloseTo(2.5); // 1,25x a entrada (Anthropic)
});
