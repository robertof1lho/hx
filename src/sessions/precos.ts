// Preços em US$ por milhão de tokens. Os modelos 5.x são CÓPIA de `src/kernel/models.ts` do hx
// (manter sincronizado); os prefixos 4.x ficam com os preços da geração 4. Modelo desconhecido
// (inclusive `claude-opus-5`, que o hx também não tem) => sem preço (null). Até 2026-10-05 os 5.x
// usavam os preços do Opus 4 (15/75, cache 1,5) e o equivalente saía ~6x maior.
import type { Tokens } from "./types.ts";

export interface Preco {
  entrada: number;
  saida: number;
  cacheLeitura: number;
  cacheCriacao: number;
}

const OPUS_5_5: Preco = { entrada: 4, saida: 20, cacheLeitura: 0.2, cacheCriacao: 5 };
const SONNET_5: Preco = { entrada: 2, saida: 10, cacheLeitura: 0.2, cacheCriacao: 2.5 };
const HAIKU: Preco = { entrada: 1, saida: 5, cacheLeitura: 0.1, cacheCriacao: 1.25 };
const OPUS_4: Preco = { entrada: 15, saida: 75, cacheLeitura: 1.5, cacheCriacao: 18.75 };
const SONNET_4: Preco = { entrada: 3, saida: 15, cacheLeitura: 0.3, cacheCriacao: 3.75 };

const EXATOS: Record<string, Preco> = {
  "claude-opus-5-5": OPUS_5_5,
  "claude-sonnet-5-5": SONNET_5,
  "claude-sonnet-5": SONNET_5,
  "claude-haiku-4-5-20251001": HAIKU,
};

const PREFIXOS: [string, Preco][] = [
  ["claude-opus-4", OPUS_4],
  ["claude-sonnet-4", SONNET_4],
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
