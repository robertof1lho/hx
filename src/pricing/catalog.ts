// Catálogo público de preços (LiteLLM) normalizado para as unidades do hx e o casamento
// id do proxy → chave do catálogo. Funções puras; ler/gravar o arquivo fica em cache.ts.
// decisão: ADR-0048
import type { ModelPrice } from "../kernel/models.ts";

/** Fonte padrão: o JSON público do LiteLLM (sem chave, ~3 MB). */
export const LITELLM_PRICES_URL =
  "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";

/** Entrada normalizada: `ModelPrice` (USD por 1M tokens) + janela e provedor. */
export interface CatalogEntry extends ModelPrice {
  /** `max_input_tokens` do catálogo. */
  contextWindow?: number;
  /** `litellm_provider`: decide se a chave com prefixo é do próprio fabricante. */
  provider?: string;
}

export type CatalogModels = Readonly<Record<string, CatalogEntry>>;

const PER_MILLION = 1_000_000;

/** USD/token → USD/1M tokens, sem o ruído de ponto flutuante (2e-6 × 1e6 = 2.0000000000000004). */
function perMillion(v: unknown): number | undefined {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return undefined;
  return Number((v * PER_MILLION).toPrecision(12));
}

/**
 * Normaliza o JSON do LiteLLM. Entra só quem tem preço numérico de entrada E de saída (o
 * `sample_spec` e as entradas `chatgpt/*` sem preço ficam de fora). Formato inesperado → `{}`.
 */
export function normalizeLitellm(raw: unknown): Record<string, CatalogEntry> {
  const out: Record<string, CatalogEntry> = {};
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (key === "sample_spec" || value === null || typeof value !== "object") continue;
    const e = value as Record<string, unknown>;
    const input = perMillion(e.input_cost_per_token);
    const output = perMillion(e.output_cost_per_token);
    if (input === undefined || output === undefined) continue;
    const entry: CatalogEntry = { input, output };
    const cached = perMillion(e.cache_read_input_token_cost);
    if (cached !== undefined) entry.cachedInput = cached;
    const created = perMillion(e.cache_creation_input_token_cost);
    if (created !== undefined) entry.cacheCreationInput = created;
    const win = e.max_input_tokens;
    if (typeof win === "number" && Number.isInteger(win) && win > 0) entry.contextWindow = win;
    if (typeof e.litellm_provider === "string") entry.provider = e.litellm_provider;
    out[key] = entry;
  }
  return out;
}

/** Prefixos de chave do próprio fabricante, com os provedores que contam como primeira parte. */
const FIRST_PARTY: readonly (readonly [string, readonly string[]])[] = [
  ["anthropic/", ["anthropic"]],
  ["openai/", ["openai"]],
  ["gemini/", ["gemini"]],
  ["vertex_ai/", ["vertex_ai", "vertex_ai-language-models"]],
];

/** Sufixo de esforço que o CLIProxy pendura no id (`gpt-oss-120b-medium`). */
const EFFORT_SUFFIX = /-(low|medium|high|minimal)$/;

function exactOrFirstParty(id: string, models: CatalogModels): string | null {
  if (models[id]) return id;
  for (const [prefix, providers] of FIRST_PARTY) {
    const key = `${prefix}${id}`;
    const entry = models[key];
    if (entry?.provider && providers.includes(entry.provider)) return key;
  }
  return null;
}

/**
 * Chave com prefixo de provedor terminada em `/<id>`. Ordem determinística: `azure/<id>` primeiro
 * (o preço de lista da OpenAI na Azure global), depois a chave com menos segmentos (evita as
 * regionais `azure/us/…`, mais caras), depois ordem alfabética.
 */
function bySuffix(id: string, models: CatalogModels): string | null {
  const tail = `/${id}`;
  const keys = Object.keys(models).filter((k) => k.endsWith(tail));
  if (keys.length === 0) return null;
  const segments = (k: string) => k.split("/").length;
  keys.sort((a, b) => {
    const az = Number(b === `azure${tail}`) - Number(a === `azure${tail}`);
    if (az !== 0) return az;
    const seg = segments(a) - segments(b);
    return seg !== 0 ? seg : a < b ? -1 : a > b ? 1 : 0;
  });
  return keys[0] ?? null;
}

/**
 * Chave do catálogo para um id do proxy, ou `null`. Ordem: alias explícito
 * (`[prices.aliases]`, vence tudo; alias para chave inexistente = `null`, sem adivinhar); chave
 * exata; chave de primeira parte (`anthropic/`, `openai/`, `gemini/`, `vertex_ai/` com o
 * provedor do fabricante); o mesmo id com `-preview`; o id sem o sufixo de esforço
 * (`-low|-medium|-high|-minimal`), pelas mesmas regras; por fim, qualquer chave `<provedor>/<id>`
 * (ver `bySuffix`) para cada uma dessas variantes.
 */
export function matchModel(
  id: string,
  models: CatalogModels,
  aliases: Readonly<Record<string, string>> = {},
): string | null {
  if (id === "") return null;
  const alias = aliases[id];
  if (alias !== undefined) return models[alias] ? alias : null;
  const stripped = EFFORT_SUFFIX.test(id) ? id.replace(EFFORT_SUFFIX, "") : null;
  const variants = [id, `${id}-preview`];
  if (stripped) variants.push(stripped, `${stripped}-preview`);
  for (const v of variants) {
    const hit = exactOrFirstParty(v, models);
    if (hit) return hit;
  }
  for (const v of variants) {
    const hit = bySuffix(v, models);
    if (hit) return hit;
  }
  return null;
}

/** Só o `ModelPrice` de uma entrada (sem janela nem provedor). */
export function priceOf(entry: CatalogEntry): ModelPrice {
  const { contextWindow: _w, provider: _p, ...price } = entry;
  return price;
}
