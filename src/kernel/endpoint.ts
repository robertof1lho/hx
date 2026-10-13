// Endpoint de LLM: o padrão é o proxy local (ADR-0010), mas `[llm].base_url` aponta para
// qualquer provedor no dialeto OpenAI. As mensagens ao usuário (doctor, preflight, LLMClient)
// nunca nomeiam a ferramenta do proxy: dizem "o endpoint de LLM (<base_url>)" e a chave de config.

/** `[llm].base_url` padrão: o CLIProxy local (ADR-0010). */
export const DEFAULT_LLM_BASE_URL = "http://127.0.0.1:8317/v1";

/** O endpoint é o CLIProxy local padrão (127.0.0.1 ou localhost na porta 8317)? */
export function isDefaultProxy(baseUrl: string): boolean {
  try {
    const u = new URL(baseUrl);
    return (u.hostname === "127.0.0.1" || u.hostname === "localhost") && u.port === "8317";
  } catch {
    return false;
  }
}

/** Como as mensagens ao usuário nomeiam o endpoint: sempre neutro, com o `base_url`. */
export function endpointName(baseUrl: string): string {
  return `o endpoint de LLM (${baseUrl.replace(/\/+$/, "")})`;
}
