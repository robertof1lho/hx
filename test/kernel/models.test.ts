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
  if (p) expect(costFor(p, 1_000_000, 0, 0)).toBeCloseTo(3);
  expect(priceFor("nao-existe", {})).toBeUndefined();
  expect(unpricedModels(["claude-sonnet-5", "nao-existe"], {})).toEqual(["nao-existe"]);
});
