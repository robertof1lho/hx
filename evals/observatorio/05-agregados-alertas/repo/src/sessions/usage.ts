// Acumulador de uso (tokens/US$) de uma sessão, com a janela de 5 min para tokens/min.
import { sumTokens, type Tokens } from "./types.ts";

export const RATE_WINDOW_MS = 5 * 60_000;

interface Recent {
  t: number;
  tokens: number;
  usd: number | null;
}

export interface Usage {
  tokens: Tokens;
  models: Set<string>;
  /** Tokens por modelo (para o preço equivalente). */
  porModelo: Map<string, Tokens>;
  recent: Recent[];
  firstMs: number | null;
  lastMs: number | null;
}

export function newUsage(): Usage {
  return {
    tokens: { entrada: 0, saida: 0, cacheLeitura: 0, cacheCriacao: 0 },
    models: new Set(),
    porModelo: new Map(),
    recent: [],
    firstMs: null,
    lastMs: null,
  };
}

export function touch(u: Usage, ms: number): void {
  if (u.firstMs === null || ms < u.firstMs) u.firstMs = ms;
  if (u.lastMs === null || ms > u.lastMs) u.lastMs = ms;
}

export function addUsage(u: Usage, ms: number | null, model: string | null, t: Tokens, usd: number | null): void {
  u.tokens.entrada += t.entrada;
  u.tokens.saida += t.saida;
  u.tokens.cacheLeitura += t.cacheLeitura;
  u.tokens.cacheCriacao += t.cacheCriacao;
  const key = model ?? "";
  if (model !== null && model !== "") u.models.add(model);
  const m = u.porModelo.get(key) ?? { entrada: 0, saida: 0, cacheLeitura: 0, cacheCriacao: 0 };
  m.entrada += t.entrada;
  m.saida += t.saida;
  m.cacheLeitura += t.cacheLeitura;
  m.cacheCriacao += t.cacheCriacao;
  u.porModelo.set(key, m);
  if (ms !== null) u.recent.push({ t: ms, tokens: sumTokens(t), usd });
}

/** Descarta eventos fora da janela e devolve tokens/min e US$/min (÷ 5). */
export function rates(u: Usage, nowMs: number): { tokensPorMin: number; usdPorMin: number } {
  const from = nowMs - RATE_WINDOW_MS;
  u.recent = u.recent.filter((r) => r.t > from);
  let tokens = 0;
  let usd = 0;
  for (const r of u.recent) {
    if (r.t > nowMs) continue;
    tokens += r.tokens;
    usd += r.usd ?? 0;
  }
  return { tokensPorMin: tokens / 5, usdPorMin: usd / 5 };
}
