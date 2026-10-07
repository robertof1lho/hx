// Redação central (SPEC-0013 Q09, D4). Única implementação: o EventLog aplica
// `redactDeep` em todo evento e os workers usam `redactForEvent` (F35).

/** Tamanho padrão de campo de texto em eventos de worker. */
export const MAX_FIELD = 500;

const PLACEHOLDER = "[redacted]";

/** Valores a apagar: env ≥ 8 chars, e sempre `HX_PROXY_KEY` (qualquer tamanho). */
function secretValues(): string[] {
  const values = new Set<string>();
  for (const v of Object.values(process.env)) {
    if (typeof v === "string" && v.length >= 8) values.add(v);
  }
  const proxy = process.env.HX_PROXY_KEY;
  if (proxy) values.add(proxy);
  return [...values].sort((a, b) => b.length - a.length);
}

function redactWith(text: string, values: string[]): string {
  let out = text;
  for (const value of values) if (out.includes(value)) out = out.split(value).join(PLACEHOLDER);
  return out;
}

/** Remove segredos de um texto, sem truncar. */
export function redactSecrets(text: string): string {
  return redactWith(text, secretValues());
}

/** Remove valores de ambiente e trunca texto antes de serializar em eventos (F35). */
export function redactForEvent(text: string, max = MAX_FIELD): string {
  const out = redactSecrets(text);
  return out.length > max ? `${out.slice(0, max)}…` : out;
}

function walk(value: unknown, values: string[]): unknown {
  if (typeof value === "string") return redactWith(value, values);
  if (Array.isArray(value)) return value.map((v) => walk(v, values));
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = walk(v, values);
    return out;
  }
  return value;
}

/** Redige recursivamente todas as strings de um valor JSON-serializável. */
export function redactDeep<T>(value: T): T {
  return walk(value, secretValues()) as T;
}

let payloadsFromConfig = false;

/** Liga o payload pelo config do projeto (`[observability] log_payloads`); o Orchestrator chama. */
export function setLogPayloads(on: boolean): void {
  payloadsFromConfig = on;
}

/**
 * Payload de LLM em eventos/exportadores. Era opt-in (Q09); desde 2026-10-06 o padrão do config
 * é ligado (`[observability] log_payloads`, padrão true). `HX_LOG_PAYLOADS=0` desliga e `=1`
 * liga, vencendo o config. Única fonte da verdade — loop, compactação e Langfuse perguntam
 * aqui. O conteúdo passa pela redação central.
 */
export function logPayloadsEnabled(): boolean {
  if (process.env.HX_LOG_PAYLOADS === "0") return false;
  return payloadsFromConfig || process.env.HX_LOG_PAYLOADS === "1";
}
