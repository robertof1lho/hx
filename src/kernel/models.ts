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
