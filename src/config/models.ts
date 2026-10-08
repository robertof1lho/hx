// Modelos na config: papéis e remapeamento por perfil (`[models]`, `[models.profiles]`) e as
// cadeias de fallback (`[fallback_models]`, com as cadeias padrão dos perfis vanilla).
import { stringMap } from "./toml.ts";

/**
 * `[fallback_models]`: cada valor tem de ser uma lista de modelos. Nome de modelo com ponto
 * sem aspas (`gpt-5.6-terra = [...]`) vira tabela aninhada no TOML e o fallback sumia em
 * silêncio (e o `hx doctor` quebrava) — recusa com a dica.
 */
export function modelLists(raw: unknown): Record<string, string[]> {
  if (raw === undefined) return {};
  const out: Record<string, string[]> = {};
  for (const [model, alts] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(alts) || alts.some((a) => typeof a !== "string")) {
      throw new Error(
        `[fallback_models] '${model}': esperado uma lista de modelos; nome de modelo com ponto precisa de aspas (ex.: "gpt-5.6-terra" = ["claude-sonnet-5"])`,
      );
    }
    out[model] = alts as string[];
  }
  return out;
}

/**
 * SPEC-0013 Q54.7: cadeias padrão dos modelos que os perfis vanilla (`.ai/agents`, piso do
 * ADR-0018) nomeiam. O perfil chega a todo projeto pelo piso, a cadeia só existia no
 * `config.toml` do repo do hx — num projeto com `[fallback_models]` próprio, o reviewer em
 * `gpt-5.6-terra` ficava sem reserva (429 de cota matou a delegação). Ficam sob as do usuário e
 * do projeto, que vencem modelo a modelo; `modelo = []` desliga uma cadeia.
 * ADR-0030: o revisor (`gpt-5.6-terra`) cai no Gemini, nunca no Claude do implementador; o
 * `gpt-5.5` não entra — divide a cota Codex com o terra e o 429 de cota derruba os dois.
 */
export const DEFAULT_FALLBACK_MODELS: Readonly<Record<string, string[]>> = {
  "claude-sonnet-5-5": ["claude-sonnet-5", "claude-haiku-4-5-20251001"],
  "claude-opus-5-5": ["claude-opus-5"],
  "gpt-5.6-terra": ["gemini-3.1-pro-low"],
  "claude-haiku-4-5-20251001": ["gemini-3.1-flash-lite"],
  "gpt-oss-120b-medium": ["claude-haiku-4-5-20251001"],
};

export function withDefaultChains(own: Record<string, string[]>): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [model, alts] of Object.entries(DEFAULT_FALLBACK_MODELS)) out[model] = [...alts];
  return { ...out, ...own };
}

/**
 * SPEC-0014 G4: `[models]` guarda papéis (`main`, `strong`, `reviewer` → modelo) e a subtabela
 * `[models.profiles]` (perfil → modelo). Separa as duas; valor de papel que não é texto é
 * recusado (nome com ponto sem aspas vira tabela no TOML, como em `[fallback_models]`).
 */
export function modelsTable(raw: Record<string, unknown> | undefined): {
  models: Record<string, string>;
  profiles: Record<string, string>;
} {
  if (raw === undefined) return { models: { main: "gpt-5.5" }, profiles: {} };
  const models: Record<string, string> = {};
  let profiles: Record<string, string> = {};
  for (const [role, value] of Object.entries(raw)) {
    if (role === "profiles") {
      profiles = stringMap(value, "[models.profiles]");
      continue;
    }
    if (typeof value !== "string") {
      throw new Error(
        `[models] '${role}': esperado o nome de um modelo; para remapear perfis use [models.profiles] (ex.: reader = "gpt-4o-mini")`,
      );
    }
    models[role] = value;
  }
  return { models, profiles };
}

/**
 * SPEC-0014 G4: aplica `[models.profiles]` aos perfis carregados — o `model:` do arquivo cede ao
 * remapeamento, sem copiar o perfil para o projeto. Devolve cópias; perfil ausente é ignorado.
 */
export function remapProfileModels<P extends { model: string | null }>(
  profiles: Record<string, P>,
  remap: Readonly<Record<string, string>>,
): Record<string, P> {
  const out: Record<string, P> = { ...profiles };
  for (const [name, model] of Object.entries(remap)) {
    const p = out[name];
    if (p && model) out[name] = { ...p, model };
  }
  return out;
}

/** Modelos em uso (papéis, perfis) sem nenhuma alternativa na cadeia — o `hx doctor` avisa. */
export function modelsWithoutFallback(
  models: readonly string[],
  chains: Readonly<Record<string, readonly string[]>>,
): string[] {
  return [...new Set(models.filter((m) => m && !chains[m]?.length))].sort();
}
