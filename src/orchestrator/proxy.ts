// O que o orquestrador pergunta ao proxy LLM: os modelos publicados (`/models`, para o seletor
// da TUI) e o preflight do run (chave aceita e ao menos um modelo publicado em cada cadeia).
import type { Config } from "../config/index.ts";
import { LLMClient, authHeaders } from "../kernel/llm.ts";
import type { AgentLike } from "../kernel/loop.ts";
import { type PreflightResult, modelChains, preflight } from "../kernel/preflight.ts";
import type { AgentProfile } from "../subagents/profiles.ts";

/** Modelos da config somados aos que o proxy publica; sem proxy, só os da config. */
export async function availableModels(cfg: Config): Promise<string[]> {
  const configured = Object.values(cfg.models).filter(Boolean);
  try {
    const response = await fetch(`${cfg.llm.baseUrl.replace(/\/+$/, "")}/models`, {
      headers: authHeaders(
        process.env[cfg.llm.apiKeyEnv] ?? "",
        cfg.llm.authHeader,
        cfg.llm.extraHeaders,
      ),
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) return [...new Set(configured)];
    const payload = (await response.json()) as { data?: Array<{ id?: string }> };
    const fromProxy = (payload.data ?? [])
      .map((item) => item.id)
      .filter((id): id is string => Boolean(id));
    return [...new Set([...configured, ...fromProxy])].sort();
  } catch {
    return [...new Set(configured)].sort();
  }
}

/**
 * SPEC-0013 Q08: preflight do proxy só quando o cliente é o LLMClient real
 * (testes e integrações com LLM falso não têm proxy a checar).
 */
export async function proxyPreflight(
  cfg: Config,
  llm: AgentLike,
  profiles: Record<string, AgentProfile>,
): Promise<PreflightResult> {
  if (!(llm instanceof LLMClient)) return { ok: true, skipped: true };
  return preflight({
    baseUrl: cfg.llm.baseUrl,
    apiKey: process.env[cfg.llm.apiKeyEnv] ?? "",
    apiKeyEnv: cfg.llm.apiKeyEnv,
    authHeader: cfg.llm.authHeader,
    extraHeaders: cfg.llm.extraHeaders,
    // SPEC-0014 G4: cada perfil e papel precisa de ao menos um modelo publicado na cadeia.
    chains: modelChains({
      profiles,
      models: cfg.models,
      fallbackModels: cfg.fallbackModels,
      defaultModel: llm.defaultModel ?? "",
      overrides: cfg.models.reviewer ? { reviewer: cfg.models.reviewer } : {},
    }),
  });
}
