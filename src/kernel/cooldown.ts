// 429 de cota: reconhecer e saber quando a cota volta. Uma regra só para o LLMClient (memória de
// modelo sem cota, SPEC-0013 Q60) e para a sonda do `hx doctor` (`sem cota até <data>`).
//
// Formas vistas no CLIProxy (run 20261009T002344-b53543, 2026-10-09):
// - `{"error":{"code":"model_cooldown","last_upstream_error":"usage_limit_reached: …",
//   "reset_seconds":N,"reset_time":"543h31m27s"}}` (Codex);
// - o mesmo `model_cooldown` com o erro do Gemini aninhado em texto:
//   `"status": "RESOURCE_EXHAUSTED"`, `"message": "… Resets in 157h36m43s."`.
// - Codex direto (run finance-plan 20261012T200642-0875b1, 2026-10-12):
//   `{"error":{"type":"usage_limit_reached",…,"resets_at":<epoch s>,"resets_in_seconds":N}}`.
// O 429 comum de rate limit ("cooling down" sem código) não é cota: segue sem memória (A46).

import { familyOf } from "./model-family.ts";

// Login de assinatura vencido no CLIProxy (ADR-0045): `503 auth_unavailable` (nenhuma credencial do
// provedor serve o modelo) ou o 401/403 do provedor com o token OAuth vencido, repassado pelo proxy.
// Esperar não resolve; refazer o login resolve. O 401 de chave errada do proxy ("invalid API key")
// não casa: esse é de configuração, não de login.
const LOGIN_EXPIRED =
  /auth_unavailable|no auth available|oauth token (?:has )?expired|token (?:has )?expired|invalid_grant|refresh[_ ]token/i;

export function loginExpired(status: number, body: string): boolean {
  return [401, 403, 500, 503].includes(status) && LOGIN_EXPIRED.test(body);
}

/** Família do modelo → provedor de login no `hx proxy login`. */
const LOGIN_OF_FAMILY: Record<string, string> = {
  anthropic: "claude",
  openai: "openai",
  google: "gemini",
};

/** `hx proxy login <provedor>` para o modelo; família sem login OAuth → o comando com menu. */
export function reloginCommand(model: string): string {
  const provider = LOGIN_OF_FAMILY[familyOf(model) ?? ""];
  return provider ? `hx proxy login ${provider}` : "hx proxy login";
}

const QUOTA_429 =
  /usage_limit_reached|insufficient_quota|quota exceeded|model_cooldown|RESOURCE_EXHAUSTED/i;

/** 429 de cota esgotada ou de credenciais em cooldown (Codex, OpenAI, Gemini, CLIProxy). */
export function quotaExhausted(status: number, body: string): boolean {
  return status === 429 && QUOTA_429.test(body);
}

/** `reset_time` do CLIProxy (`543h31m27s`, `12m`, `30s`) em segundos; ilegível → null. */
export function parseResetTime(text: string): number | null {
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?$/.exec(text.trim());
  if (!m || (!m[1] && !m[2] && !m[3])) return null;
  return Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Math.round(Number(m[3] ?? 0));
}

/**
 * Segundos até a cota voltar, pelo corpo do 429: `reset_seconds`/`resets_in_seconds` (número),
 * `reset_time` do CLIProxy ou `resets_at` do Codex (epoch em segundos, contra `nowMs`); sem JSON
 * legível (corpo cortado), os mesmos campos por regex; por fim o `Resets in 157h36m43s` do
 * Gemini aninhado. Nada disso → null.
 */
export function resetSeconds(body: string, nowMs: number = Date.now()): number | null {
  const untilEpoch = (at: number) => Math.max(0, Math.round(at - nowMs / 1000));
  try {
    const err = (JSON.parse(body) as { error?: Record<string, unknown> }).error;
    if (err && typeof err === "object") {
      if (typeof err.reset_seconds === "number" && err.reset_seconds >= 0) return err.reset_seconds;
      if (typeof err.resets_in_seconds === "number" && err.resets_in_seconds >= 0)
        return err.resets_in_seconds;
      if (typeof err.reset_time === "string") {
        const s = parseResetTime(err.reset_time);
        if (s !== null) return s;
      }
      if (typeof err.resets_at === "number" && err.resets_at > 0) return untilEpoch(err.resets_at);
    }
  } catch {
    // corpo não-JSON ou cortado: as regex abaixo
  }
  const secs = /"resets?_(?:in_)?seconds"\s*:\s*(\d+(?:\.\d+)?)/.exec(body);
  if (secs?.[1]) return Math.round(Number(secs[1]));
  const at = /"resets_at"\s*:\s*(\d+(?:\.\d+)?)/.exec(body);
  if (at?.[1]) return untilEpoch(Number(at[1]));
  const time = /"reset_time"\s*:\s*"([^"]+)"/.exec(body);
  const fromTime = time?.[1] ? parseResetTime(time[1]) : null;
  if (fromTime !== null) return fromTime;
  const gemini = /Resets in ((?:\d+h)?(?:\d+m)?(?:\d+(?:\.\d+)?s)?)/i.exec(body);
  return gemini?.[1] ? parseResetTime(gemini[1]) : null;
}

/** Provedor nomeado como esgotado pelo CLIProxy: `… cooling down via provider antigravity`. */
const VIA_PROVIDER = /\bvia provider ([\w.-]+)/i;

/** Nome do provedor que o corpo do 429 diz esgotado (`via provider X`); senão null. */
export function exhaustedProviderOf(body: string): string | null {
  return VIA_PROVIDER.exec(body)?.[1] ?? null;
}

/**
 * Auditoria de 329 runs (2026-10-21, I2): depois de um 429 de cota, a cadeia tentava outro modelo
 * do MESMO provedor e levava 429 de novo (69 vezes em 51 runs, `gemini-3.1-pro-low` →
 * `gemini-pro-agent`). A cota que acaba é da conta no provedor, não do modelo: um 429 de cota com
 * reset dito pelo proxy, ou que nomeia o provedor como esgotado, esfria o provedor inteiro. O 429
 * comum de rate limit (sem reset, sem provedor) segue como antes: só o modelo, ou nada.
 */
export function providerQuotaExhausted(status: number, body: string): boolean {
  if (!quotaExhausted(status, body)) return false;
  return resetSeconds(body) !== null || exhaustedProviderOf(body) !== null;
}
