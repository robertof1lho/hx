// Redação de segredos em texto livre (logs, status, assuntos de commit). Pura.
// O TLD não pode ser sufixo de unidade systemd: `user@1000.service`, `getty@tty1.service` não são e-mails.
const EMAIL_RE =
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.(?!(?:service|socket|timer|mount|scope|slice|target|path|swap|device)\b)[A-Za-z]{2,}/g;
const AUTH_PATH_RE = /(\bauth\/)(?!<redigido>)[^\s"'`,;)<>]+/gi;
const BEARER_RE = /\bBearer\s+(?!<redigido>)[A-Za-z0-9._~+/=-]+/gi;
const SK_RE = /\bsk-[A-Za-z0-9_-]{6,}/g;
// chave cujo nome contém key/token/secret/password: `api_key=abc`, `"token": "abc"`, `password: x`.
const KEY_VALUE_RE =
  /((?:["']?)[A-Za-z0-9_.-]*(?:key|token|secret|passw(?:or)?d)[A-Za-z0-9_.-]*(?:["']?)\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;&}"']+)/gi;

export const REDACTED = "<redigido>";

export function redact(text: string): string {
  return text
    .replace(BEARER_RE, `Bearer ${REDACTED}`)
    .replace(AUTH_PATH_RE, `$1${REDACTED}`)
    .replace(EMAIL_RE, "<email>")
    .replace(SK_RE, REDACTED)
    .replace(KEY_VALUE_RE, (_all, key: string, value: string) => {
      const quote = value.startsWith('"') ? '"' : value.startsWith("'") ? "'" : "";
      return `${key}${quote}${REDACTED}${quote}`;
    });
}

// Aplica `redact` a toda string de uma estrutura JSON-like (chaves de objeto ficam como estão).
export function redactDeep<T>(value: T): T {
  return walk(value) as T;
}

function walk(value: unknown): unknown {
  if (typeof value === "string") return redact(value);
  if (Array.isArray(value)) return value.map(walk);
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = walk(v);
    return out;
  }
  return value;
}
