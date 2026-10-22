// ADR-0048: precedência [prices] > pricing.json > embutido (P3) e a janela de contexto do
// cache no mapa que o loop recebe (P4).
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import { PRICE_CATALOG, costFor, priceFor } from "../../src/kernel/models.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";
import type { PricingCache } from "../../src/pricing/cache.ts";
import { normalizeLitellm } from "../../src/pricing/catalog.ts";
import {
  configuredModels,
  effectiveContextWindows,
  effectivePrices,
  resolvePrice,
} from "../../src/pricing/resolve.ts";

const MODELS = normalizeLitellm(
  JSON.parse(readFileSync(join(import.meta.dir, "litellm-fixture.json"), "utf8")),
);
const CACHE: PricingCache = {
  version: 1,
  source: "fixture",
  fetchedAt: "2026-10-21T00:00:00.000Z",
  models: { ...MODELS, "gpt-5.5": { input: 5, output: 30 } },
};

describe("precedência de preço (P3)", () => {
  const src = {
    prices: { "claude-sonnet-5-5": { input: 9, output: 99 } },
    priceAliases: {},
    pricingCache: CACHE,
  };

  test("[prices] vence o cache; cache vence o embutido; embutido sem cache", () => {
    expect(resolvePrice("claude-sonnet-5-5", src)).toEqual({
      price: { input: 9, output: 99 },
      source: "config",
    });
    // gpt-5.5 está no embutido a 1.25/10 e no cache a 5/30
    expect(PRICE_CATALOG["gpt-5.5"]?.input).toBe(1.25);
    expect(resolvePrice("gpt-5.5", src)).toMatchObject({ source: "cache", key: "gpt-5.5" });
    expect(resolvePrice("gpt-5.5", { ...src, pricingCache: null })).toMatchObject({
      source: "builtin",
      price: { input: 1.25 },
    });
    expect(resolvePrice("modelo-sem-preco", src)).toBeUndefined();
  });

  test("a tabela do LLMClient aplica a mesma precedência via priceFor", () => {
    const table = effectivePrices(["claude-sonnet-5-5", "gpt-5.5", "gpt-oss-120b-medium"], src);
    expect(priceFor("claude-sonnet-5-5", table)).toEqual({ input: 9, output: 99 });
    expect(priceFor("gpt-5.5", table)).toEqual({ input: 5, output: 30 });
    expect(priceFor("gpt-oss-120b-medium", table)).toEqual({ input: 0.15, output: 0.6 });
    // fora da lista: só o embutido
    expect(priceFor("claude-opus-5-5", table)).toEqual(PRICE_CATALOG["claude-opus-5-5"]);
    expect(
      costFor(priceFor("gpt-oss-120b-medium", table) ?? { input: 0, output: 0 }, 1e6, 1e6, 0),
    ).toBeCloseTo(0.75);
  });

  test("sem cache, a tabela é só o [prices]", () => {
    expect(effectivePrices(["gpt-5.5"], { ...src, pricingCache: null })).toEqual(src.prices);
  });
});

describe("janelas de contexto (P4)", () => {
  test("[model_catalog] vence; sem ele, a janela do cache", () => {
    const w = effectiveContextWindows(
      ["claude-sonnet-5-5", "gpt-5.6-terra", "desconhecido"],
      { "claude-sonnet-5-5": { contextWindow: 200_000 } },
      { priceAliases: {}, pricingCache: CACHE },
    );
    expect(w).toEqual({ "claude-sonnet-5-5": 200_000, "gpt-5.6-terra": 922_000 });
  });
});

test("configuredModels junta papéis, perfis, pools, cadeias, catálogo e naming sem repetir", () => {
  expect(
    configuredModels(
      {
        models: { main: "a", reviewer: "" },
        modelProfiles: { reader: "b" },
        modelPools: { executor: ["c", "a"] },
        fallbackModels: { a: ["d"] },
        modelCatalog: { e: {} },
        panelReviewer: ["f"],
        naming: { model: "g" },
      },
      ["h", ""],
    ),
  ).toEqual(["a", "b", "h", "c", "d", "e", "f", "g"]);
});

function projeto(pricing: string | null, extraToml = ""): { dir: string; home: string } {
  const dir = mkdtempSync(join(tmpdir(), "hx-precos-proj-"));
  const home = mkdtempSync(join(tmpdir(), "hx-precos-home-"));
  mkdirSync(join(dir, ".ai", "agents"), { recursive: true });
  writeFileSync(
    join(dir, ".ai", "agents", "manager.md"),
    "---\nname: manager\ndescription: d\nmodel: gpt-oss-120b-medium\n---\np\n",
  );
  writeFileSync(
    join(dir, "config.toml"),
    `[operations]\nbackend = "local"\n[models]\nmain = "gpt-5.6-terra"\n${extraToml}`,
  );
  if (pricing !== null) writeFileSync(join(home, "pricing.json"), pricing);
  return { dir, home };
}

async function withHome<T>(home: string, fn: () => Promise<T>): Promise<T> {
  const prev = process.env.HX_HOME;
  process.env.HX_HOME = home;
  try {
    return await fn();
  } finally {
    process.env.HX_HOME = prev;
  }
}

describe("loadConfig + Orchestrator", () => {
  test("P3: pricing.json corrompido ou ausente nunca lança; vira null", async () => {
    for (const pricing of ["{corrompido", null]) {
      const { dir, home } = projeto(pricing);
      const cfg = await withHome(home, () => loadConfig(dir));
      expect(cfg.pricingCache).toBeNull();
      expect(cfg.prices).toEqual({});
    }
  });

  test("P3: [prices.aliases] sai do [prices] e vai para priceAliases", async () => {
    const { dir, home } = projeto(
      JSON.stringify(CACHE),
      '[prices]\n"gpt-5.6-terra" = { input = 1.0, output = 2.0 }\n[prices.aliases]\n"meu-modelo" = "cerebras/gpt-oss-120b"\n',
    );
    const cfg = await withHome(home, () => loadConfig(dir));
    expect(cfg.prices).toEqual({ "gpt-5.6-terra": { input: 1, output: 2 } });
    expect(cfg.priceAliases).toEqual({ "meu-modelo": "cerebras/gpt-oss-120b" });
    expect(cfg.pricingCache?.source).toBe("fixture");
    expect(resolvePrice("meu-modelo", cfg)).toMatchObject({ key: "cerebras/gpt-oss-120b" });
  });

  test("P4: o mapa de janelas do loop vem do cache quando [model_catalog] não tem o modelo", async () => {
    const { dir, home } = projeto(
      JSON.stringify(CACHE),
      '[model_catalog."gpt-5.6-terra"]\ncontext_window = 400000\n',
    );
    const orch = await withHome(home, async () =>
      Orchestrator.create(await loadConfig(dir), { echo: false }),
    );
    // main do [model_catalog]; o modelo do perfil manager (gpt-oss) do cache
    expect(orch.contextWindows["gpt-5.6-terra"]).toBe(400_000);
    expect(orch.contextWindows["gpt-oss-120b-medium"]).toBe(131_072);
    // a troca de modelo na TUI acrescenta a janela do modelo novo ao mesmo mapa
    orch.setDefaultModel("claude-haiku-4-5-20251001");
    expect(orch.contextWindows["claude-haiku-4-5-20251001"]).toBe(200_000);
  });
});
