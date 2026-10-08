// Ordem da cadeia de fallback (`[fallback_models]`): uma regra só, usada pelo LLMClient na
// chamada e pelo `hx doctor` para dizer qual reserva vai responder.

/**
 * Próxima alternativa depois que `current` falhou num pedido de `requested`: a lista de
 * `[fallback_models]` do modelo pedido, em ordem; esgotada, a cadeia própria de `current`.
 * `pick` escolhe o primeiro candidato não tentado (e, no LLMClient, permitido pela guarda de
 * família). Mesma regra no LLMClient e no `fallbackOrder` do doctor.
 */
export function nextFallback(
  requested: string,
  current: string,
  chains: Readonly<Record<string, readonly string[]>>,
  pick: (candidates: readonly string[]) => string | undefined,
): string | undefined {
  return pick(chains[requested] ?? []) ?? pick(chains[current] ?? []);
}

/** Ordem em que o LLMClient tenta os modelos de um pedido quando todos falham (sem guarda). */
export function fallbackOrder(
  requested: string,
  chains: Readonly<Record<string, readonly string[]>>,
): string[] {
  const order = [requested];
  const tried = new Set(order);
  const pick = (cs: readonly string[]) => cs.find((c) => !tried.has(c));
  for (let m: string | undefined = requested; m !== undefined; ) {
    m = nextFallback(requested, m, chains, pick);
    if (m !== undefined) {
      tried.add(m);
      order.push(m);
    }
  }
  return order;
}
