// Modelos na config: papéis e remapeamento por perfil (`[models]`, `[models.profiles]`) e as
// cadeias de fallback (`[fallback_models]`, com as cadeias padrão dos perfis vanilla).
import { FAMILY_GUARD_MODES, type FamilyGuardMode } from "../kernel/model-family.ts";
import { DEFAULT_MAIN_MODEL } from "../kernel/models.ts";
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
 * ADR-0030: o revisor e os juízes (`gpt-5.6-terra`) caem no Gemini, nunca no Claude do
 * implementador; o `gpt-5.5` não entra — divide a cota Codex com o terra e o 429 de cota derruba
 * os dois. A cadeia do `main` (`claude-sonnet-5-5`) fica toda na família Claude: a família que
 * serve o `main` entra na guarda dos juízes, e um fallback dele no Gemini bloquearia a reserva
 * deles. Por isso o haiku não tem cadeia própria (antes ia ao Gemini e, pela ordem do
 * `fallbackOrder`, viraria a 3ª reserva do `main`). O leitor (reader/researcher) não tem
 * guarda de família: cai no Gemini barato e depois no haiku.
 * Em 2026-10-08 a cota Codex (~22 dias) e a do Gemini Pro (~6,5 dias) esgotaram juntas e o
 * revisor ficou sem modelo fora do Claude. A cadeia chegou a terminar em `gpt-oss-120b-medium` e
 * `gemini-3.1-flash-lite`; no run 20261009T002344-b53543 o gpt-oss serviu o completion-judge e
 * respondeu 14 vezes sem chamar ferramenta nenhuma — não age como juiz com ferramentas. Desde a
 * emenda de 2026-10-09 do ADR-0030 a cadeia termina em `claude-opus-5-5`: só alcançável com
 * `family_guard = "prefer"` (juiz degradado, marcado no report); com `strict` a guarda o recusa e
 * a chamada falha fechado sem esperar.
 * Emenda de 2026-10-13 (decisão do dono): a Anthropic é a assinatura principal, então todo papel
 * tem a escada Claude na cadeia e toda cadeia termina no Haiku; o Sonnet da escada é o 5.5, não o
 * 5. O juiz desce Opus 5.5 → Opus 5 → Haiku: o Sonnet 5.5 é o `main`, e juiz nunca usa o modelo do
 * implementador. O `gemini-3-flash` fica fora da cadeia do juiz de propósito: entraria como juiz
 * único e desligaria o painel Claude + Gemini (ADR-0043).
 */
export const DEFAULT_FALLBACK_MODELS: Readonly<Record<string, string[]>> = {
  "claude-sonnet-5-5": [
    "claude-sonnet-5",
    "claude-opus-5-5",
    "claude-opus-5",
    "claude-haiku-4-5-20251001",
  ],
  "claude-opus-5-5": [
    "claude-opus-5",
    "claude-sonnet-5-5",
    "claude-sonnet-5",
    "claude-haiku-4-5-20251001",
  ],
  "gpt-5.6-terra": [
    "gemini-3.1-pro-low",
    "gemini-pro-agent",
    "claude-opus-5-5",
    "claude-opus-5",
    "claude-haiku-4-5-20251001",
  ],
  "gpt-oss-120b-medium": [
    "gemini-3-flash",
    "claude-sonnet-5-5",
    "claude-sonnet-5",
    "claude-haiku-4-5-20251001",
  ],
};

export function withDefaultChains(own: Record<string, string[]>): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [model, alts] of Object.entries(DEFAULT_FALLBACK_MODELS)) out[model] = [...alts];
  return { ...out, ...own };
}

/**
 * ADR-0030 (emenda 2026-10-09): padrão de `[models] family_guard`. `prefer` mantém o run de pé
 * quando a outra família inteira está sem cota (juiz degradado, marcado no report). `model`
 * (emenda 2026-10-14) é escolha explícita do dono: o repo do hx a fixa no `.hx/config.toml`.
 */
export const DEFAULT_FAMILY_GUARD: FamilyGuardMode = "prefer";

/**
 * SPEC-0014 G4: `[models]` guarda papéis (`main`, `strong`, `reviewer` → modelo) e a subtabela
 * `[models.profiles]` (perfil → modelo). Separa as duas; valor de papel que não é texto é
 * recusado (nome com ponto sem aspas vira tabela no TOML, como em `[fallback_models]`).
 */
export function modelsTable(raw: Record<string, unknown> | undefined): {
  models: Record<string, string>;
  profiles: Record<string, string>;
  familyGuard: FamilyGuardMode;
  panelReviewer: string[];
} {
  if (raw === undefined) {
    return {
      models: { main: DEFAULT_MAIN_MODEL },
      profiles: {},
      familyGuard: DEFAULT_FAMILY_GUARD,
      panelReviewer: [...DEFAULT_PANEL_REVIEWER],
    };
  }
  const models: Record<string, string> = {};
  let profiles: Record<string, string> = {};
  let familyGuard = DEFAULT_FAMILY_GUARD;
  let panelReviewer = [...DEFAULT_PANEL_REVIEWER];
  for (const [role, value] of Object.entries(raw)) {
    if (role === "profiles") {
      profiles = stringMap(value, "[models.profiles]");
      continue;
    }
    if (role === "panel_reviewer") {
      panelReviewer = panelChain(value);
      continue;
    }
    if (role === "family_guard") {
      if (!FAMILY_GUARD_MODES.includes(value as FamilyGuardMode)) {
        throw new Error(
          `[models] family_guard: esperado "strict", "prefer" ou "model", veio ${JSON.stringify(value)}`,
        );
      }
      familyGuard = value as FamilyGuardMode;
      continue;
    }
    if (typeof value !== "string") {
      throw new Error(
        `[models] '${role}': esperado o nome de um modelo; para remapear perfis use [models.profiles] (ex.: reader = "gpt-4o-mini")`,
      );
    }
    models[role] = value;
  }
  // `[models]` sem `main` (só reviewer, por exemplo): o main padrão; valor explícito fica.
  if (models.main === undefined) models.main = DEFAULT_MAIN_MODEL;
  return { models, profiles, familyGuard, panelReviewer };
}

/**
 * ADR-0043: padrão de `[models] panel_reviewer` — o segundo juiz quando a revisão roda sem
 * independência de família. Sondado em 2026-10-13 pelo CLIProxy: `gemini-3-flash` responde e
 * chama ferramentas certo; o `gpt-oss-120b-medium` passa numa chamada isolada mas travou como
 * juiz em laço longo (run b53543), por isso fica fora.
 */
export const DEFAULT_PANEL_REVIEWER: readonly string[] = ["gemini-3-flash"];

/** `panel_reviewer`: um modelo ou uma lista (cadeia, na ordem); `[]` desliga o painel. */
function panelChain(value: unknown): string[] {
  if (typeof value === "string") return value.trim() === "" ? [] : [value.trim()];
  if (Array.isArray(value) && value.every((v) => typeof v === "string"))
    return (value as string[]).map((v) => v.trim()).filter(Boolean);
  throw new Error(
    `[models] panel_reviewer: esperado um modelo ou uma lista de modelos, veio ${JSON.stringify(value)}`,
  );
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
