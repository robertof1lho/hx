// Família de modelo (quem treinou os pesos) e a guarda de diversidade dos juízes.
// decisão: ADR-0030
// decisão: ADR-0013
//
// Um perfil com `avoid_family: implementer` (revisor, juízes, oráculos) julga a mudança com
// outra família que não a do implementador. O fallback em 429 não pode desfazer isso em
// silêncio: modelo da mesma família (ou de família desconhecida) fica fora da cadeia e, sem
// alternativa permitida, a chamada falha fechado (`family_guard = "strict"`). Com `"prefer"`,
// esgotadas as de outra família, vale um modelo da família do implementador diferente do que o
// serviu — marcado em `model_family_degraded` e no report. Com `"model"` (emenda 2026-10-14), o
// juiz segue a cadeia na ordem e só os modelos do implementador ficam fora; juiz da mesma família
// sai igualmente marcado em `model_family_degraded` (sem independência de família).

/**
 * `[models] family_guard`: `strict` falha fechado; `prefer` degrada só sem outra família; `model`
 * segue a cadeia e recusa só os modelos do implementador (família desconhecida segue recusada).
 */
export type FamilyGuardMode = "strict" | "prefer" | "model";

export const FAMILY_GUARD_MODES: readonly FamilyGuardMode[] = ["strict", "prefer", "model"];

/** Prefixo do id → família. Primeiro que casa vence; `[model_families]` vem antes de todos. */
const BUILTIN_FAMILIES: readonly (readonly [RegExp, string])[] = [
  [/^claude-/, "anthropic"],
  [/^(?:gpt-|chatgpt-|codex-|o\d)/, "openai"],
  [/^(?:gemini-|gemma-)/, "google"],
  [/^deepseek-/, "deepseek"],
  [/^qwen/, "qwen"],
  [/^(?:llama|meta-llama)/, "meta"],
  [/^(?:mistral|codestral|devstral|magistral)/, "mistral"],
  [/^grok-/, "xai"],
  [/^kimi-/, "moonshot"],
  [/^glm-/, "zhipu"],
];

/**
 * Família de um modelo: `[model_families]` (glob no id → família, ordem do arquivo) e, sem
 * casamento, o prefixo do id (o trecho depois da última `/`, para ids `provedor/modelo`).
 * Desconhecida → null: quem exige outra família trata null como bloqueado.
 */
export function familyOf(
  model: string,
  overrides: Readonly<Record<string, string>> = {},
): string | null {
  for (const [pattern, family] of Object.entries(overrides)) {
    if (new Bun.Glob(pattern).match(model)) return family;
  }
  const id = model.slice(model.lastIndexOf("/") + 1).toLowerCase();
  for (const [re, family] of BUILTIN_FAMILIES) if (re.test(id)) return family;
  return null;
}

/** Perfis cujo modelo é o do implementador: a família que de fato os serviu entra no conjunto. */
export const IMPLEMENTER_AGENTS: ReadonlySet<string> = new Set(["main", "implementer"]);

export interface FamilyVerdict {
  allowed: boolean;
  family: string | null;
  /**
   * Por que bloqueou: mesma família, família do modelo desconhecida, a do implementador
   * desconhecida ou (modo `model`) o próprio modelo do implementador.
   */
  reason?: "same_family" | "unknown_family" | "implementer_family_unknown" | "implementer_model";
  /** Modo `model`: permitido, mas da família do implementador (julgamento sem independência). */
  sameFamily?: boolean;
}

/**
 * Estado da guarda num cliente (um run): quais agentes evitam a família do implementador e
 * quais famílias serviram o implementador até aqui. A família do implementador é a do modelo
 * default no momento da chamada (o `models.main`, ou o que a TUI trocou) somada às que de fato
 * responderam a `main`/`implementer` neste run (fallback incluso).
 */
export class FamilyGuard {
  #guarded: Set<string>;
  readonly #served = new Set<string>();
  /** Modelos que de fato responderam a `main`/`implementer` (o `prefer` não julga com eles). */
  readonly #servedModels = new Set<string>();
  #servedUnknown = false;

  constructor(
    guardedAgents: Iterable<string> = [],
    readonly overrides: Readonly<Record<string, string>> = {},
  ) {
    this.#guarded = new Set(guardedAgents);
  }

  setGuarded(agents: Iterable<string>): void {
    this.#guarded = new Set(agents);
  }

  guards(agent: string | undefined): boolean {
    return agent !== undefined && this.#guarded.has(agent);
  }

  family(model: string): string | null {
    return familyOf(model, this.overrides);
  }

  /** Famílias do implementador; null entre elas = alguma desconhecida. */
  implementerFamilies(defaultModel: string): (string | null)[] {
    const fams = new Set<string | null>([this.family(defaultModel), ...this.#served]);
    if (this.#servedUnknown) fams.add(null);
    return [...fams];
  }

  /** Modelos do implementador: o default e os que de fato o serviram neste run. */
  implementerModels(defaultModel: string): Set<string> {
    return new Set([defaultModel, ...this.#servedModels]);
  }

  /**
   * Veredito da guarda para um candidato. `strict`/`prefer` (padrão): só família conhecida e
   * diferente da do implementador. `model`: qualquer família conhecida, menos os modelos do
   * implementador; o da mesma família sai com `sameFamily`. Família desconhecida (do candidato ou
   * do implementador) bloqueia em todos os modos: a guarda não prova que não é o mesmo modelo
   * com outro nome.
   */
  verdict(model: string, defaultModel: string, mode: FamilyGuardMode = "strict"): FamilyVerdict {
    const family = this.family(model);
    const impl = this.implementerFamilies(defaultModel);
    if (impl.includes(null))
      return { allowed: false, family, reason: "implementer_family_unknown" };
    if (family === null) return { allowed: false, family, reason: "unknown_family" };
    if (mode === "model") {
      if (this.implementerModels(defaultModel).has(model))
        return { allowed: false, family, reason: "implementer_model" };
      return impl.includes(family)
        ? { allowed: true, family, sameFamily: true }
        : { allowed: true, family };
    }
    if (impl.includes(family)) return { allowed: false, family, reason: "same_family" };
    return { allowed: true, family };
  }

  /** Registra quem de fato respondeu a um agente implementador. */
  recordServed(agent: string | undefined, model: string): void {
    if (agent === undefined || !IMPLEMENTER_AGENTS.has(agent) || this.guards(agent)) return;
    this.#servedModels.add(model);
    const family = this.family(model);
    if (family === null) this.#servedUnknown = true;
    else this.#served.add(family);
  }
}
