export type ModelTier = "fast" | "balanced" | "strong";
export type TaskComplexity = "low" | "medium" | "high";
export type TaskRisk = "low" | "medium" | "high";
export type ModelRole = "executor" | "reviewer" | "specialist";

export interface TaskProfile {
  role: ModelRole;
  complexity: TaskComplexity;
  risk: TaskRisk;
  needsCoding: boolean;
  contextTokens: number;
  preferredModel?: string | null;
}

export interface ModelSpec {
  id: string;
  tier: ModelTier;
  coding: boolean;
  review: boolean;
  contextWindow: number;
}

export interface ModelSelection {
  model: string;
  fallbacks: string[];
  reason: string;
}

export interface ModelRouterConfig {
  catalog: ModelSpec[];
  pools: Partial<Record<ModelRole, string[]>>;
  fallbackModels?: Record<string, string[]>;
}

const TIER_RANK: Record<ModelTier, number> = { fast: 0, balanced: 1, strong: 2 };

function requiredTier(profile: TaskProfile): ModelTier {
  if (profile.complexity === "high" || profile.risk === "high") return "strong";
  if (profile.complexity === "medium" || profile.risk === "medium") return "balanced";
  return "fast";
}

export class ModelRegistry {
  readonly models: Map<string, ModelSpec>;

  constructor(catalog: ModelSpec[]) {
    this.models = new Map(catalog.map((model) => [model.id, model]));
  }

  get(id: string): ModelSpec | undefined {
    return this.models.get(id);
  }
}

export class ModelRouter {
  readonly registry: ModelRegistry;
  readonly pools: Partial<Record<ModelRole, string[]>>;
  readonly fallbackModels: Record<string, string[]>;

  constructor(config: ModelRouterConfig) {
    this.registry = new ModelRegistry(config.catalog);
    this.pools = config.pools;
    this.fallbackModels = config.fallbackModels ?? {};
  }

  select(profile: TaskProfile): ModelSelection {
    if (profile.preferredModel) {
      return this.selection(profile.preferredModel, "explicit_model");
    }

    const candidates = this.pools[profile.role] ?? [];
    const tier = requiredTier(profile);
    const model = candidates
      .map((id) => this.registry.get(id))
      .find(
        (candidate) =>
          candidate &&
          TIER_RANK[candidate.tier] >= TIER_RANK[tier] &&
          candidate.contextWindow >= profile.contextTokens &&
          (!profile.needsCoding || candidate.coding) &&
          (profile.role !== "reviewer" || candidate.review),
      );

    if (!model) throw new Error(`nenhum modelo elegível para pool '${profile.role}'`);
    return this.selection(model.id, `${profile.role}:${tier}`);
  }

  selection(model: string, reason: string): ModelSelection {
    return { model, fallbacks: this.fallbackModels[model] ?? [], reason };
  }
}

/** Subconjunto da Config que a seleção lê — mantém este módulo sem importar config.ts. */
export interface ModelRoutingConfig {
  models: Record<string, string>;
  modelPools: Record<string, string[]>;
  modelCatalog: Record<
    string,
    { tier?: ModelTier; coding?: boolean; review?: boolean; contextWindow?: number }
  >;
  fallbackModels: Record<string, string[]>;
}

/** Janela de contexto por modelo, só dos que a declaram no catálogo (`context_window`). */
export function contextWindowsOf(
  catalog: Readonly<Record<string, { contextWindow?: number }>>,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [id, entry] of Object.entries(catalog)) {
    if (entry.contextWindow !== undefined) out[id] = entry.contextWindow;
  }
  return out;
}

/**
 * Modelo do executor quando `[model_pools].executor` existe; `null` caso
 * contrário — aí vale `models.main`, exatamente como antes do roteamento.
 * Modelo fora do catálogo assume os defaults permissivos (fast, coding, sem
 * limite de contexto), então um pool sem catálogo escolhe o primeiro da lista.
 */
export function selectExecutorModel(cfg: ModelRoutingConfig): ModelSelection | null {
  const pool = cfg.modelPools.executor;
  if (!pool?.length) return null;
  const ids = new Set([...pool, ...Object.keys(cfg.modelCatalog)]);
  const catalog: ModelSpec[] = [...ids].map((id) => {
    const c = cfg.modelCatalog[id];
    return {
      id,
      tier: c?.tier ?? "fast",
      coding: c?.coding ?? true,
      review: c?.review ?? false,
      contextWindow: c?.contextWindow ?? Number.MAX_SAFE_INTEGER,
    };
  });
  return new ModelRouter({
    catalog,
    pools: { executor: pool },
    fallbackModels: cfg.fallbackModels,
  }).select({
    role: "executor",
    complexity: "low",
    risk: "low",
    needsCoding: true,
    contextTokens: 0,
  });
}

/**
 * Modelo do `main` (implementador) quando nenhum config o define. Claude: a cota Codex do
 * `gpt-5.5` esgotou em 2026-10-08 e derrubava todo projeto novo; a cadeia padrão dele fica na
 * mesma família (`[fallback_models]`, ADR-0030), para não invadir a família dos juízes.
 */
export const DEFAULT_MAIN_MODEL = "claude-sonnet-5-5";

/**
 * Preço por 1M tokens, em USD. `cachedInput` é o preço do token de entrada
 * servido do cache do provedor; ausente, o cache cobra como entrada normal.
 */
export interface ModelPrice {
  input: number;
  output: number;
  cachedInput?: number;
  /** Preço do token de entrada ESCRITO no cache; ausente, cobra como entrada normal. */
  cacheCreationInput?: number;
}

/**
 * Data em que os preços do catálogo foram conferidos. Custo = equivalente de
 * API (ADR-0011, emenda 2026-10-03): mesmo em assinatura, o hx mede quanto a
 * chamada custaria pela API pública. É o último recurso (ADR-0048): `[prices]` do config >
 * `$HX_HOME/pricing.json` (`hx prices update`, semanal) > esta tabela.
 */
export const PRICE_CATALOG_DATE = "2026-10-08";

/**
 * Modelos vistos nos runs e no config.toml do hx. Leitura de cache = 10% da entrada;
 * criação de cache (só Anthropic) = 125% da entrada.
 */
export const PRICE_CATALOG: Readonly<Record<string, ModelPrice>> = {
  "gpt-5.5": { input: 1.25, output: 10.0, cachedInput: 0.125 },
  "gpt-5.6-terra": { input: 2.5, output: 20.0, cachedInput: 0.25 },
  // Claude: https://platform.claude.com/docs/en/about-claude/pricing (conferida 2026-10-08).
  // Leitura de cache e escrita de 5 min (1,25× a entrada) explícitas; Opus 5.5 e Sonnet 5.5 leem
  // cache a 0,05× a entrada, os demais a 0,1×.
  "claude-opus-5-5": { input: 4.0, output: 20.0, cachedInput: 0.2, cacheCreationInput: 5.0 },
  "claude-opus-5": { input: 5.0, output: 25.0, cachedInput: 0.5, cacheCreationInput: 6.25 },
  "claude-sonnet-5-5": { input: 2.0, output: 10.0, cachedInput: 0.1, cacheCreationInput: 2.5 },
  "claude-sonnet-5": { input: 2.0, output: 10.0, cachedInput: 0.2, cacheCreationInput: 2.5 },
  "claude-haiku-4-5-20251001": {
    input: 1.0,
    output: 5.0,
    cachedInput: 0.1,
    cacheCreationInput: 1.25,
  },
  "claude-3-5-haiku-20241022": {
    input: 0.8,
    output: 4.0,
    cachedInput: 0.08,
    cacheCreationInput: 1.0,
  },
  // Gemini: https://ai.google.dev/gemini-api/docs/pricing (camada paga, texto; conferida
  // 2026-10-08). Os aliases do CLIProxy gemini-3.1-pro-low, gemini-pro-agent e gemini-3-flash
  // não aparecem com esse id na página (ela lista gemini-3.1-pro-preview e gemini-3-flash-preview):
  // ficam sem preço até o operador declarar em [prices]. gpt-oss-120b-medium idem (sem página).
  "gemini-3.1-flash-lite": { input: 0.25, output: 1.5, cachedInput: 0.025 },
};

/**
 * Preço do modelo: `overrides` vence o catálogo embutido; `undefined` = desconhecido. O
 * orquestrador passa em `overrides` o `[prices]` mais os preços do `pricing.json` dos modelos
 * em uso (`effectivePrices`, ADR-0048).
 */
export function priceFor(
  model: string,
  overrides: Readonly<Record<string, ModelPrice>>,
): ModelPrice | undefined {
  return overrides[model] ?? PRICE_CATALOG[model];
}

/**
 * USD de uma chamada. `cachedIn` (lido do cache) e `cacheCreationIn` (escrito no
 * cache) são partes de `inTok`; juntos nunca passam dele (leitura tem prioridade).
 */
export function costFor(
  price: ModelPrice,
  inTok: number,
  outTok: number,
  cachedIn: number,
  cacheCreationIn = 0,
): number {
  const cached = Math.min(Math.max(cachedIn, 0), inTok);
  const created = Math.min(Math.max(cacheCreationIn, 0), inTok - cached);
  const plain = inTok - cached - created;
  return (
    (plain * price.input +
      cached * (price.cachedInput ?? price.input) +
      created * (price.cacheCreationInput ?? price.input) +
      outTok * price.output) /
    1_000_000
  );
}

/** Modelos (sem repetição, na ordem dada) que não têm preço no config nem no catálogo. */
export function unpricedModels(
  models: readonly string[],
  overrides: Readonly<Record<string, ModelPrice>>,
): string[] {
  return [...new Set(models)].filter((m) => m !== "" && !priceFor(m, overrides));
}
