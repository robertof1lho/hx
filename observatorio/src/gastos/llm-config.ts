// Modelo do resumo de gastos: o proxy do hx (`[llm] base_url`, chave pela variável `api_key_env`
// do `.hx/config.toml` da raiz do hx) e a cadeia de reservas `[fallback_models]` do hx para o
// modelo. `[gastos]` do observatorio.toml sobrescreve cada peça. A chave nunca vem de arquivo.
import { join } from "node:path";
import type { GastosConfig } from "../config.ts";
import {
  DEFAULT_JANELA,
  DEFAULT_LIMIAR_USD,
  DEFAULT_ORCAMENTO_TOKENS,
  DEFAULT_RESUMO_MODELO,
  type LlmConfig,
  type ResumoConfig,
} from "./resumo.ts";

const DEFAULT_BASE_URL = "http://127.0.0.1:8317/v1";
const DEFAULT_KEY_ENV = "HX_PROXY_KEY";

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);

export function resolveGastosLlm(
  gastos: GastosConfig | undefined,
  hxRoot: string,
  env: Record<string, string | undefined>,
  readText: (path: string) => string | null,
): LlmConfig {
  let hx: Rec = {};
  const text = readText(join(hxRoot, ".hx", "config.toml"));
  if (text !== null) {
    try {
      const v: unknown = Bun.TOML.parse(text);
      if (isRec(v)) hx = v;
    } catch {
      hx = {};
    }
  }
  const llm = isRec(hx.llm) ? hx.llm : {};
  const modelo = gastos?.modelo ?? DEFAULT_RESUMO_MODELO;
  const chain = isRec(hx.fallback_models) ? hx.fallback_models[modelo] : undefined;
  const reservas = gastos?.fallback ?? (Array.isArray(chain) ? chain.filter((x): x is string => typeof x === "string") : []);
  const keyEnv = gastos?.apiKeyEnv ?? (typeof llm.api_key_env === "string" ? llm.api_key_env : DEFAULT_KEY_ENV);
  return {
    baseUrl: gastos?.baseUrl ?? (typeof llm.base_url === "string" ? llm.base_url : DEFAULT_BASE_URL),
    apiKey: env[keyEnv] || null,
    modelos: [modelo, ...reservas.filter((m) => m !== modelo)],
  };
}

export function resolveResumoConfig(gastos: GastosConfig | undefined): ResumoConfig {
  return {
    limiarUsd: gastos?.limiarUsd ?? DEFAULT_LIMIAR_USD,
    orcamentoTokens: gastos?.orcamentoTokens ?? DEFAULT_ORCAMENTO_TOKENS,
    janela: gastos?.janela ?? DEFAULT_JANELA,
  };
}
