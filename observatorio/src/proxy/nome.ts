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

/**
 * Situação curta de uma conta indisponível: "login vencido" quando o token OAuth venceu (o
 * remédio é `hx proxy login <provedor>`), "sem cota" quando o provedor recusou por limite de uso.
 */
export function situacaoConta(c: { status: string; mensagem?: string; loginVencido?: boolean }): string {
  const texto = `${c.status} ${c.mensagem ?? ""}`;
  if (c.loginVencido === true || textoLoginVencido(texto)) return "login vencido";
  if (texto.includes("usage_limit_reached")) return "sem cota";
  return c.status || "indisponível";
}

// Login de assinatura vencido (mesma regex de `src/kernel/cooldown.ts` do hx, ADR-0045): esperar
// não resolve, só refazer o login. A chave errada do proxy ("invalid API key") não casa.
const LOGIN_VENCIDO =
  /auth_unavailable|no auth available|oauth token (?:has )?expired|token (?:has )?expired|invalid_grant|refresh[_ ]token/i;

export function textoLoginVencido(texto: string): boolean {
  return LOGIN_VENCIDO.test(texto);
}

// Provedor do CLIProxy (tipo da conta ou prefixo do arquivo no auth-dir) → provedor do
// `hx proxy login` (mesma tabela de `PROVIDERS` em `src/cli-commands/cliproxy.ts` do hx).
const LOGIN_DO_PROVEDOR: Record<string, string> = {
  codex: "openai",
  openai: "openai",
  claude: "claude",
  anthropic: "claude",
  antigravity: "gemini",
  gemini: "gemini",
  "gemini-cli": "gemini",
};

/** Provedor do `hx proxy login` para um provedor do proxy; "" quando o hx não sabe logar nele. */
export function provedorLogin(provedor: string): string {
  return LOGIN_DO_PROVEDOR[provedor.toLowerCase()] ?? "";
}

/** Prefixo do arquivo de credencial no auth-dir (`<prefixo>-<email>.json`) por provedor do hx. */
export const PREFIXO_ARQUIVO: readonly { login: string; prefixo: string }[] = [
  { login: "openai", prefixo: "codex" },
  { login: "claude", prefixo: "claude" },
  { login: "gemini", prefixo: "antigravity" },
];
