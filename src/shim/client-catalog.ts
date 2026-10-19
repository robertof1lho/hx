export type GatewayClient = "anthropic" | "openai";

type CatalogModel = Record<string, unknown> & { id?: unknown };

/** Applies the client policy without changing the upstream catalog entries. */
export function catalogForClient<T extends CatalogModel>(
  models: readonly T[],
  client: GatewayClient,
): T[] {
  if (client === "openai") return [...models];
  return models.filter((model) => {
    const id = String(model.id ?? "");
    // O Claude Code só torna selecionáveis modelos externos quando eles têm
    // um ID compatível com seu gateway. O alias é técnico; o display_name
    // continua sendo o ID GPT legível. Não exponha aliases de outros provedores.
    if (/^claude-gateway-gpt-/i.test(id)) return true;
    return /^claude-(?!gateway-)/i.test(id);
  });
}
