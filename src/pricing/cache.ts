// `$HX_HOME/pricing.json`: leitura que nunca lança, gravação atômica e a atualização
// (`hx prices update`) com fetch injetável. decisão: ADR-0048
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { type CatalogEntry, LITELLM_PRICES_URL, normalizeLitellm } from "./catalog.ts";

export const PRICING_FILE = "pricing.json";
export const PRICING_VERSION = 1;
/** Acima disto o `hx doctor` avisa (o timer é semanal: duas rodadas perdidas). */
export const PRICING_STALE_DAYS = 14;
/** Teto do download (o JSON tem ~3 MB). */
export const PRICING_FETCH_TIMEOUT_MS = 60_000;

export interface PricingCache {
  version: number;
  source: string;
  /** ISO 8601. */
  fetchedAt: string;
  models: Record<string, CatalogEntry>;
}

export function pricingPath(hxHome: string): string {
  return join(hxHome, PRICING_FILE);
}

function isEntry(v: unknown): v is CatalogEntry {
  if (v === null || typeof v !== "object") return false;
  const e = v as Record<string, unknown>;
  return typeof e.input === "number" && typeof e.output === "number";
}

/** Valida o formato; qualquer desvio → `null` (o chamador cai na próxima fonte). */
export function parsePricingCache(text: string): PricingCache | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (raw === null || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.version !== PRICING_VERSION || typeof r.source !== "string") return null;
  if (typeof r.fetchedAt !== "string" || Number.isNaN(Date.parse(r.fetchedAt))) return null;
  if (r.models === null || typeof r.models !== "object" || Array.isArray(r.models)) return null;
  const models: Record<string, CatalogEntry> = {};
  for (const [k, v] of Object.entries(r.models as Record<string, unknown>)) {
    if (isEntry(v)) models[k] = v;
  }
  return { version: PRICING_VERSION, source: r.source, fetchedAt: r.fetchedAt, models };
}

/** Cache ausente, ilegível ou corrompido → `null`, nunca exceção: o run não pode cair por isto. */
export function readPricingCache(path: string): PricingCache | null {
  try {
    if (!existsSync(path)) return null;
    return parsePricingCache(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

/** Grava num temporário ao lado e renomeia: quem lê nunca vê um arquivo pela metade. */
export function writePricingCache(path: string, cache: PricingCache): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(cache)}\n`);
    renameSync(tmp, path);
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {
      // o temporário pode nem ter sido criado
    }
    throw e;
  }
}

/** Idade em dias (fração); `fetchedAt` inválido → `Infinity`. */
export function cacheAgeDays(cache: PricingCache, now: Date): number {
  const t = Date.parse(cache.fetchedAt);
  return Number.isNaN(t) ? Number.POSITIVE_INFINITY : (now.getTime() - t) / 86_400_000;
}

export type FetchLike = (url: string, init: { signal: AbortSignal }) => Promise<Response>;

export interface UpdateOpts {
  path: string;
  fetch: FetchLike;
  url?: string;
  now?: Date;
  timeoutMs?: number;
}

export type UpdateResult =
  | { ok: true; models: number; path: string; fetchedAt: string }
  | { ok: false; error: string };

/**
 * Baixa, normaliza e grava. Qualquer falha (rede, timeout, HTTP ≠ 2xx, JSON inválido, catálogo
 * vazio) devolve o erro e deixa o arquivo anterior intacto.
 */
export async function updatePricing(opts: UpdateOpts): Promise<UpdateResult> {
  const url = opts.url ?? LITELLM_PRICES_URL;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? PRICING_FETCH_TIMEOUT_MS);
  let raw: unknown;
  try {
    const res = await opts.fetch(url, { signal: ctrl.signal });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status} em ${url}` };
    const text = await res.text();
    try {
      raw = JSON.parse(text);
    } catch {
      return { ok: false, error: `resposta de ${url} não é JSON` };
    }
  } catch (e) {
    const msg = ctrl.signal.aborted ? "tempo esgotado" : e instanceof Error ? e.message : String(e);
    return { ok: false, error: `falha ao baixar ${url}: ${msg}` };
  } finally {
    clearTimeout(timer);
  }
  const models = normalizeLitellm(raw);
  const count = Object.keys(models).length;
  if (count === 0) return { ok: false, error: `catálogo de ${url} sem nenhum modelo com preço` };
  const fetchedAt = (opts.now ?? new Date()).toISOString();
  try {
    writePricingCache(opts.path, { version: PRICING_VERSION, source: url, fetchedAt, models });
  } catch (e) {
    return {
      ok: false,
      error: `falha ao gravar ${opts.path}: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
  return { ok: true, models: count, path: opts.path, fetchedAt };
}
