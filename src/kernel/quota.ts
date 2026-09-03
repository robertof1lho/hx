// paridade: reference/harness/kernel/quota.py
// Resolve qual cota de assinatura um modelo consome, por glob no id do modelo.
// Sem chamada de rede: casamento de string contra o mapa de [quota] do config.

export function providerFor(model: string, quotaMap: Record<string, string>): string | null {
  // primeiro padrão que casa vence, na ordem de inserção do objeto
  // (o TOML nativo do Bun preserva a ordem do arquivo).
  for (const [pattern, provider] of Object.entries(quotaMap)) {
    if (new Bun.Glob(pattern).match(model)) return provider;
  }
  return null;
}
