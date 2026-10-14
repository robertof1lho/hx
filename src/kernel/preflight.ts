// SPEC-0013 Q08: preflight barato do proxy antes da 1ª chamada de LLM.
// `GET {baseUrl}/models` (0 tokens, nunca `chat/completions`). Só reprova o que é
// certamente fatal — chave rejeitada (config) ou proxy fora/5xx (provider); o resto
// passa, para um falso-negativo não bloquear runs. `HX_NO_PREFLIGHT=1` desliga.
// SPEC-0014 G4 (D5): com `chains`, confere também se cada cadeia de modelos (perfil ou papel →
// fallbacks) tem ao menos um modelo no `/models`; nenhum → falha antes de gastar, com a dica de
// remapear. SPEC-0014 G5 (D6): o cabeçalho de autenticação vem de `[llm].auth_header`.
import { fallbackOrder } from "./fallback.ts";
import { authHeaders } from "./llm.ts";
import { FamilyGuard, type FamilyGuardMode } from "./model-family.ts";

export type PreflightResult =
  | { ok: true; skipped?: boolean }
  | { ok: false; failureClass: "config" | "provider"; message: string };

/** Uma cadeia de modelos a conferir: o dono (perfil ou papel), os modelos em ordem e a dica. */
export interface ModelChain {
  /** `perfil reader`, `[models].main` — só para a mensagem. */
  owner: string;
  /** Modelo pedido primeiro, depois as alternativas na ordem do LLMClient (`fallbackOrder`). */
  models: string[];
  /** Perfil com `avoid_family: implementer` (ADR-0030): a guarda de família filtra a cadeia. */
  guarded?: boolean;
  /** Linha de config que remapeia o dono (`[models.profiles] reader = "<modelo>"`). */
  remap: string;
}

export interface PreflightOptions {
  baseUrl: string;
  apiKey: string;
  /** Nome da variável da chave, só para a mensagem acionável. */
  apiKeyEnv: string;
  /** SPEC-0014 G5: `"bearer"` (padrão) ou nome do cabeçalho que leva a chave. */
  authHeader?: string;
  extraHeaders?: Record<string, string>;
  /** SPEC-0014 G4: cadeias a conferir contra o `/models`; ausente = só a alcançabilidade. */
  chains?: ModelChain[];
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
}

/** Resultado do `GET /models`: ids publicados, ou null quando o catálogo não é legível/vazio. */
export type ModelsListing =
  | { ok: true; ids: string[] | null }
  | { ok: false; failureClass: "config" | "provider"; message: string };

/**
 * `GET {baseUrl}/models` com a autenticação configurada. 401/403 → config; conexão recusada e
 * 5xx → provider. Catálogo fora do formato OpenAI (`{data: [{id}]}`) ou vazio vira `ids: null`:
 * a conferência de modelos é pulada em vez de reprovar um provedor que não lista modelos.
 */
export async function listModels(opts: PreflightOptions): Promise<ModelsListing> {
  const base = opts.baseUrl.replace(/\/+$/, "");
  let response: Response;
  try {
    response = await fetch(`${base}/models`, {
      headers: authHeaders(opts.apiKey, opts.authHeader, opts.extraHeaders),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 5_000),
    });
  } catch (e) {
    return {
      ok: false,
      failureClass: "provider",
      message: `endpoint de LLM inacessível em ${base} (${String(e)}): confira [llm].base_url e se o endpoint está no ar; HX_NO_PREFLIGHT=1 pula esta checagem`,
    };
  }
  if (response.status === 401 || response.status === 403) {
    return {
      ok: false,
      failureClass: "config",
      message: `endpoint de LLM em ${base} rejeitou a chave (HTTP ${response.status}): confira $${opts.apiKeyEnv} ([llm].api_key_env) e [llm].auth_header`,
    };
  }
  if (response.status >= 500) {
    return {
      ok: false,
      failureClass: "provider",
      message: `endpoint de LLM em ${base} respondeu HTTP ${response.status} em /models: provedor indisponível`,
    };
  }
  if (!response.ok) return { ok: true, ids: null };
  try {
    const payload = (await response.json()) as { data?: unknown };
    if (!Array.isArray(payload.data)) return { ok: true, ids: null };
    const ids = payload.data
      .map((item) => (item as { id?: unknown } | null)?.id)
      .filter((id): id is string => typeof id === "string" && id !== "");
    return { ok: true, ids: ids.length ? ids : null };
  } catch {
    return { ok: true, ids: null };
  }
}

/**
 * SPEC-0014 G4: uma linha acionável por cadeia sem nenhum modelo publicado em `available`.
 * Cadeias vazias (modelo não configurado) são ignoradas.
 */
export function missingChains(
  chains: readonly ModelChain[],
  available: readonly string[],
): string[] {
  const have = new Set(available);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const chain of chains) {
    const models = chain.models.filter(Boolean);
    if (!models.length || models.some((m) => have.has(m))) continue;
    const line = `nenhum modelo de ${chain.owner} (${models.join(" → ")}) existe em /models do provedor: remapeie com ${chain.remap}`;
    if (seen.has(line)) continue;
    seen.add(line);
    out.push(line);
  }
  return out;
}

/** Perfil visto pelo preflight: só o que decide o modelo que ele pede. */
export interface ChainProfile {
  model: string | null;
  runtime?: string;
  avoidFamily?: "implementer";
}

/**
 * SPEC-0014 G4: as cadeias que um run pode pedir. Por perfil de runtime `model`: o modelo dele
 * (`overrides[nome]`, senão o `model:` do perfil — já com `[models.profiles]` aplicado —, senão o
 * modelo padrão, quando nenhum papel já o cobre) seguido da cadeia de fallback. Por papel de `[models]` não vazio: o modelo e a
 * cadeia dele.
 */
export function modelChains(input: {
  profiles: Readonly<Record<string, ChainProfile>>;
  models: Readonly<Record<string, string>>;
  fallbackModels: Readonly<Record<string, readonly string[]>>;
  defaultModel: string;
  /** Perfil → modelo que de fato vale para ele (ex.: `reviewer` ← `[models].reviewer`). */
  overrides?: Readonly<Record<string, string>>;
}): ModelChain[] {
  const chainOf = (m: string) => fallbackOrder(m, input.fallbackModels);
  const out: ModelChain[] = [];
  for (const [role, model] of Object.entries(input.models).sort(([a], [b]) => a.localeCompare(b))) {
    if (!model) continue;
    out.push({
      owner: `[models].${role}`,
      models: chainOf(model),
      remap: `[models] ${role} = "<modelo disponível>"`,
    });
  }
  for (const [name, p] of Object.entries(input.profiles).sort(([a], [b]) => a.localeCompare(b))) {
    if ((p.runtime ?? "model") !== "model") continue;
    const own = input.overrides?.[name] || p.model;
    // Perfil sem modelo próprio usa o padrão; se um papel já confere esse modelo, não repete.
    if (!own && Object.values(input.models).includes(input.defaultModel)) continue;
    const model = own || input.defaultModel;
    if (!model) continue;
    out.push({
      owner: `perfil ${name}`,
      models: chainOf(model),
      remap: `[models.profiles] ${name} = "<modelo disponível>"`,
      ...(p.avoidFamily === "implementer" ? { guarded: true } : {}),
    });
  }
  return out;
}

/** ADR-0030: um juiz (`avoid_family: implementer`) sem nenhum modelo que a guarda deixe usar. */
export interface BlockedJudge {
  /** Nome do perfil. */
  profile: string;
  /** Candidatos na ordem do LLMClient (modelo do perfil, depois a cadeia de fallback). */
  models: string[];
  /** Por que o primeiro candidato foi recusado (o de cada um está no `FamilyGuard.verdict`). */
  reason: "same_model" | "same_family" | "unknown_family" | "implementer_family_unknown";
}

/**
 * ADR-0030: os juízes que um run não consegue servir — nenhum candidato da cadeia passa pela
 * guarda de família contra o `main`. Mesma regra do LLMClient no início do run: permitido é o de
 * família conhecida e diferente da do `main`; com `prefer`, também um da família do `main` que não
 * é o próprio `main` (julgamento degradado); com `model`, qualquer família conhecida menos o
 * próprio `main`. Família do `main` desconhecida bloqueia todos (`implementer_family_unknown`).
 * Perfil sem modelo próprio usa o `main` (sempre bloqueado).
 */
export function blockedJudges(input: {
  profiles: Readonly<Record<string, ChainProfile>>;
  fallbackModels: Readonly<Record<string, readonly string[]>>;
  mainModel: string;
  familyGuard: FamilyGuardMode;
  modelFamilies?: Readonly<Record<string, string>>;
  /** Perfil → modelo que de fato vale para ele (ex.: `reviewer` ← `[models].reviewer`). */
  overrides?: Readonly<Record<string, string>>;
}): BlockedJudge[] {
  const guard = new FamilyGuard([], input.modelFamilies ?? {});
  const out: BlockedJudge[] = [];
  for (const [name, p] of Object.entries(input.profiles).sort(([a], [b]) => a.localeCompare(b))) {
    if (p.avoidFamily !== "implementer" || (p.runtime ?? "model") !== "model") continue;
    const model = input.overrides?.[name] || p.model || input.mainModel;
    const models = fallbackOrder(model, input.fallbackModels);
    let reason: BlockedJudge["reason"] | undefined;
    const allowed = models.some((m) => {
      const v = guard.verdict(m, input.mainModel, input.familyGuard);
      if (v.allowed) return true;
      if (v.reason === "implementer_model") {
        reason ??= "same_model";
        return false;
      }
      const degradable = input.familyGuard === "prefer" && v.reason === "same_family";
      if (degradable && m !== input.mainModel) return true;
      reason ??= degradable ? "same_model" : (v.reason ?? "same_family");
      return false;
    });
    if (!allowed) out.push({ profile: name, models, reason: reason ?? "same_family" });
  }
  return out;
}

export async function preflight(opts: PreflightOptions): Promise<PreflightResult> {
  const env = opts.env ?? process.env;
  if (env.HX_NO_PREFLIGHT === "1") return { ok: true, skipped: true };
  const listing = await listModels(opts);
  if (!listing.ok) return listing;
  if (opts.chains?.length && listing.ids) {
    const missing = missingChains(opts.chains, listing.ids);
    if (missing.length) {
      return { ok: false, failureClass: "config", message: missing.join("; ") };
    }
  }
  return { ok: true };
}

/**
 * SPEC-0014 R2: Bun abaixo do mínimo de `.bun-version` (só vale rodando do código-fonte; o
 * binário compilado traz o próprio Bun). Devolve a linha acionável, ou null quando está ok ou
 * quando o mínimo não é uma versão legível.
 */
export function bunVersionProblem(current: string, required: string): string | null {
  const min = required.trim();
  if (!/^\d+\.\d+\.\d+/.test(min)) return null;
  if (Bun.semver.order(current, min) >= 0) return null;
  return `Bun ${current} abaixo do mínimo ${min} (.bun-version): atualize com \`bun upgrade\``;
}
