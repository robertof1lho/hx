// Preço e janela de contexto efetivos por modelo, combinando as três fontes.
// decisão: ADR-0048
import { type ModelPrice, PRICE_CATALOG, contextWindowsOf } from "../kernel/models.ts";
import type { PricingCache } from "./cache.ts";
import { matchModel, priceOf } from "./catalog.ts";

/** O que a resolução lê da Config (sem importar config/index.ts). */
export interface PricingSources {
  /** `[prices]` do config (USD por 1M tokens). */
  prices: Readonly<Record<string, ModelPrice>>;
  /** `[prices.aliases]`: id do proxy → chave do catálogo. */
  priceAliases: Readonly<Record<string, string>>;
  /** `$HX_HOME/pricing.json`; `null` = ausente ou inválido. */
  pricingCache: PricingCache | null;
}

export type PriceSource = "config" | "cache" | "builtin";

export interface ResolvedPrice {
  price: ModelPrice;
  source: PriceSource;
  /** Chave do catálogo casada (só `source: "cache"`). */
  key?: string;
}

/** Precedência: `[prices]` do projeto > `pricing.json` > `PRICE_CATALOG` embutido. */
export function resolvePrice(model: string, src: PricingSources): ResolvedPrice | undefined {
  const own = src.prices[model];
  if (own) return { price: own, source: "config" };
  if (src.pricingCache) {
    const key = matchModel(model, src.pricingCache.models, src.priceAliases);
    const entry = key ? src.pricingCache.models[key] : undefined;
    if (key && entry) return { price: priceOf(entry), source: "cache", key };
  }
  const builtin = PRICE_CATALOG[model];
  return builtin ? { price: builtin, source: "builtin" } : undefined;
}

/**
 * Tabela de preços para o `LLMClient` (que consulta `overrides[modelo] ?? PRICE_CATALOG`): o
 * `[prices]` do config mais, para cada modelo dado, o preço do cache. O cache entra por cima do
 * embutido; o `[prices]` por cima de tudo. Objeto mutável: `addModelPrice` acrescenta um modelo
 * escolhido depois (troca de modelo na TUI).
 */
export function effectivePrices(
  models: readonly string[],
  src: PricingSources,
): Record<string, ModelPrice> {
  const out: Record<string, ModelPrice> = { ...src.prices };
  for (const m of models) addModelPrice(out, m, src);
  return out;
}

export function addModelPrice(
  table: Record<string, ModelPrice>,
  model: string,
  src: PricingSources,
): void {
  if (model === "" || table[model]) return;
  const r = resolvePrice(model, src);
  if (r && r.source === "cache") table[model] = r.price;
}

/**
 * Janelas de contexto para o medidor do loop: `[model_catalog].context_window` vence; sem ele,
 * o `contextWindow` do cache para cada modelo dado.
 */
export function effectiveContextWindows(
  models: readonly string[],
  catalog: Readonly<Record<string, { contextWindow?: number }>>,
  src: Pick<PricingSources, "priceAliases" | "pricingCache">,
): Record<string, number> {
  const out: Record<string, number> = {};
  const cache = src.pricingCache;
  if (cache) {
    for (const m of new Set(models)) {
      const key = m === "" ? null : matchModel(m, cache.models, src.priceAliases);
      const win = key ? cache.models[key]?.contextWindow : undefined;
      if (win !== undefined) out[m] = win;
    }
  }
  return { ...out, ...contextWindowsOf(catalog) };
}

/** O que `configuredModels` lê da Config. */
export interface ModelSources {
  models: Readonly<Record<string, string>>;
  modelProfiles: Readonly<Record<string, string>>;
  modelPools: Readonly<Record<string, readonly string[]>>;
  fallbackModels: Readonly<Record<string, readonly string[]>>;
  modelCatalog: Readonly<Record<string, unknown>>;
  panelReviewer?: readonly string[];
  naming?: { model?: string };
}

/**
 * Todos os modelos que o config usa, sem repetição e na ordem: papéis (`[models]`), perfis
 * (`[models.profiles]` e os `model:` dados em `extra`), pools, cadeias de fallback, catálogo,
 * painel de juízes e `[naming]`.
 */
export function configuredModels(cfg: ModelSources, extra: readonly string[] = []): string[] {
  const all = [
    ...Object.values(cfg.models),
    ...Object.values(cfg.modelProfiles),
    ...extra,
    ...Object.values(cfg.modelPools).flat(),
    ...Object.entries(cfg.fallbackModels).flatMap(([k, v]) => [k, ...v]),
    ...Object.keys(cfg.modelCatalog),
    ...(cfg.panelReviewer ?? []),
    ...(cfg.naming?.model ? [cfg.naming.model] : []),
  ];
  return [...new Set(all.map((m) => m.trim()).filter((m) => m !== ""))];
}
