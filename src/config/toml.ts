// Leitura e mescla das tabelas TOML de configuração (`~/.hx/config.toml`, `.hx/config.toml`,
// `config.toml`) e utilitários de forma usados pelos parsers das seções.
import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Merge recursivo de duas tabelas TOML. `override` vence.
 *
 * Regras (deliberadamente previsíveis):
 * - Tabelas aninhadas são mescladas chave a chave, então o projeto pode
 *   sobrescrever `[llm].base_url` sem perder `[llm].api_key_env` do global.
 * - Arrays são SUBSTITUÍDOS por inteiro, nunca concatenados. Um projeto que
 *   define `allow_commands` declara a lista completa; concatenar deixaria o
 *   usuário sem meio de REMOVER um comando herdado do global.
 * - `undefined` no override não apaga o valor do base.
 */
export function mergeRaw(
  base: Record<string, unknown>,
  override: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(override)) {
    if (v === undefined) continue;
    const prev = out[k];
    out[k] = isPlainObject(prev) && isPlainObject(v) ? mergeRaw(prev, v) : v;
  }
  return out;
}

export async function readToml(path: string): Promise<Record<string, unknown>> {
  if (!existsSync(path)) return {};
  const mod = await import(pathToFileURL(path).href, { with: { type: "toml" } });
  const raw = mod.default as unknown;
  return isPlainObject(raw) ? raw : {};
}

export function snakeToCamel(o: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(o).map(([k, v]) => [k.replace(/_(\w)/g, (_, c: string) => c.toUpperCase()), v]),
  );
}

/** Tabela TOML de texto → texto (`[models.profiles]`, `[llm].extra_headers`). */
export function stringMap(raw: unknown, where: string): Record<string, string> {
  if (raw === undefined) return {};
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error(`${where}: esperado uma tabela de chave = "texto"`);
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== "string") throw new Error(`${where} '${k}': esperado texto`);
    out[k] = v;
  }
  return out;
}
