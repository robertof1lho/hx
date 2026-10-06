// Nome legível de uma conta do proxy (mesma regra de `nomeConta` em tui/spark.go):
// "claude#4c6d71a0a4b1b91e" → "Claude"; com duas contas do mesmo provedor, "Claude ·4c6d".
export function nomeConta(conta: string, todas: { conta: string }[] = []): string {
  const [prov = "", id = ""] = conta.split("#");
  const nome =
    prov
      .split(/[-_]/)
      .filter((p) => p !== "")
      .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
      .join(" ") || conta;
  const mesmos = todas.filter((c) => c.conta.split("#")[0] === prov).length;
  return mesmos > 1 && id !== "" ? `${nome} ·${id.slice(0, 4)}` : nome;
}

/** Situação curta de uma conta indisponível: "sem cota" quando o provedor recusou por limite de uso. */
export function situacaoConta(c: { status: string; mensagem?: string }): string {
  if (`${c.status} ${c.mensagem ?? ""}`.includes("usage_limit_reached")) return "sem cota";
  return c.status || "indisponível";
}
