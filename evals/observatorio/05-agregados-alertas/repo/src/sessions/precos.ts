// Preços em US$ por milhão de tokens. CÓPIA da tabela do hx: manter sincronizada com ela.
// Valores públicos da Anthropic. Modelo desconhecido => sem preço (null).
import type { Tokens } from "./types.ts";

export interface Preco {
  entrada: number;
  saida: number;
  cacheLeitura: number;
  cacheCriacao: number;
}

const OPUS: Preco = { entrada: 15, saida: 75, cacheLeitura: 1.5, cacheCriacao: 18.75 };
const SONNET: Preco = { entrada: 3, saida: 15, cacheLeitura: 0.3, cacheCriacao: 3.75 };
const HAIKU: Preco = { entrada: 1, saida: 5, cacheLeitura: 0.1, cacheCriacao: 1.25 };

const EXATOS: Record<string, Preco> = {
  "claude-opus-5-5": OPUS,
  "claude-sonnet-5-5": SONNET,
  "claude-sonnet-5": SONNET,
  "claude-haiku-4-5-20251001": HAIKU,
};

const PREFIXOS: [string, Preco][] = [
  ["claude-opus-4", OPUS],
  ["claude-sonnet-4", SONNET],
  ["claude-haiku-4", HAIKU],
];

export function precoDoModelo(modelo: string): Preco | null {
  const exato = EXATOS[modelo];
  if (exato !== undefined) return exato;
  for (const [prefixo, preco] of PREFIXOS) if (modelo.startsWith(prefixo)) return preco;
  return null;
}

export function usdDe(modelo: string, t: Tokens): number | null {
  const p = precoDoModelo(modelo);
  if (p === null) return null;
  return (
    (t.entrada * p.entrada + t.saida * p.saida + t.cacheLeitura * p.cacheLeitura + t.cacheCriacao * p.cacheCriacao) /
    1_000_000
  );
}
