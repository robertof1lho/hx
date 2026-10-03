// SPEC-0013 Q08: preflight barato do proxy antes da 1ª chamada de LLM.
// `GET {baseUrl}/models` (0 tokens, nunca `chat/completions`). Só reprova o que é
// certamente fatal — chave rejeitada (config) ou proxy fora/5xx (provider); o resto
// passa, para um falso-negativo não bloquear runs. `HX_NO_PREFLIGHT=1` desliga.

export type PreflightResult =
  | { ok: true; skipped?: boolean }
  | { ok: false; failureClass: "config" | "provider"; message: string };

export interface PreflightOptions {
  baseUrl: string;
  apiKey: string;
  /** Nome da variável da chave, só para a mensagem acionável. */
  apiKeyEnv: string;
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
}

export async function preflight(opts: PreflightOptions): Promise<PreflightResult> {
  const env = opts.env ?? process.env;
  if (env.HX_NO_PREFLIGHT === "1") return { ok: true, skipped: true };
  const base = opts.baseUrl.replace(/\/+$/, "");
  let response: Response;
  try {
    response = await fetch(`${base}/models`, {
      headers: { Authorization: `Bearer ${opts.apiKey}` },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 5_000),
    });
  } catch (e) {
    return {
      ok: false,
      failureClass: "provider",
      message: `proxy inacessível em ${base} (${String(e)}): suba o CLIProxy ou confira [llm].base_url; HX_NO_PREFLIGHT=1 pula esta checagem`,
    };
  }
  if (response.status === 401 || response.status === 403) {
    return {
      ok: false,
      failureClass: "config",
      message: `proxy em ${base} rejeitou a chave (HTTP ${response.status}): confira $${opts.apiKeyEnv} e api-keys do proxy`,
    };
  }
  if (response.status >= 500) {
    return {
      ok: false,
      failureClass: "provider",
      message: `proxy em ${base} respondeu HTTP ${response.status} em /models: provedor indisponível`,
    };
  }
  return { ok: true };
}
