// Tipos dos CLIProxy observados (só leitura).

export interface ProxyJournal {
  scope: "user" | "system";
  unit: string;
}

export interface ProxyConfig {
  name: string;
  // Proxy local: URL da API (ex.: http://127.0.0.1:8317).
  url?: string;
  // Proxy de VM: nome de uma `[[vms]]`; o log vem pelo ssh dessa VM.
  vm?: string;
  journal: ProxyJournal;
  // Nome da variável de ambiente com a chave de gerência (o valor nunca vem do arquivo).
  keyEnv?: string;
  // true: o observatório é o único consumidor da fila (leitura destrutiva).
  usageQueue: boolean;
  // Base do shim do hx (`hx shim serve`, ADR-0046). Ausente: http://127.0.0.1:8788 só no proxy
  // local em 127.0.0.1/localhost; proxy de VM sem `shim_url` não é sondado.
  shimUrl?: string;
  // auth-dir do CLIProxy (só os NOMES dos arquivos são lidos). Ausente: ~/.cli-proxy-api no proxy
  // local; proxy de VM sem `auth_dir` não tem contas por arquivo.
  authDir?: string;
}

export interface ShimStatus {
  estado: "ok" | "fora";
  porta: number;
  // Por que está fora (conexão recusada, outro serviço na porta); "" quando ok.
  motivo: string;
}

// Contas por provedor do hx contadas pelos nomes dos arquivos do auth-dir (sem estado nem uso).
export interface ContasArquivo {
  // Provedor do `hx proxy login`: openai | claude | gemini.
  provedor: string;
  // Prefixo dos arquivos (`codex`, `claude`, `antigravity`).
  prefixo: string;
  contas: number;
}

// Provedor com login vencido e o comando que resolve.
export interface LoginVencido {
  provedor: string;
  comando: string;
  // "conta": estado da conta na gerência; "log": falha upstream recente no journal.
  origem: "conta" | "log";
}

export type ProxyEstado = "ok" | "degradado" | "fora" | "chave recusada" | "sem chave";

export interface GinEntry {
  // Instante (ms) da linha no journal.
  t: number;
  status: number;
  latencyMs: number;
  // Rota sem query string.
  route: string;
  method: string;
}

export interface UpstreamFailure {
  t: number;
  provider: string;
  model: string;
  durationMs: number | null;
  // Erro curto, já redigido.
  erro: string;
}

export type LogEvent = { kind: "gin"; entry: GinEntry } | { kind: "upstream"; failure: UpstreamFailure };

export interface LatencyStats {
  n: number;
  p50: number | null;
  p95: number | null;
  max: number | null;
}

export interface WindowStats {
  janelaMin: number;
  total: number;
  reqPorMin: number;
  porRota: Record<string, { total: number; reqPorMin: number }>;
  // Só rotas de geração.
  geracao: LatencyStats;
  // `/v1/models`, contado à parte.
  rapidas: LatencyStats;
  status: { "2xx": number; "4xx": number; "5xx": number; "499": number; outros: number };
  // % de 4xx/5xx/499 entre as gerações; `null` quando não houve geração na janela.
  erroPct: number | null;
  // % de 4xx entre as requisições de geração.
  geracao4xxPct: number;
  falhasUpstream: number;
}

export interface Account {
  // `<provedor>#<auth_index>`: nunca e-mail, id ou nome do arquivo.
  conta: string;
  provedor: string;
  status: string;
  mensagem: string;
  desativada: boolean;
  indisponivel: boolean;
  success: number;
  failed: number;
  serie: { janela: string; success: number; failed: number }[];
  ultimaRenovacao: string | null;
  // Token OAuth vencido (regex de login do hx): o remédio é `hx proxy login <loginProvedor>`.
  loginVencido: boolean;
  // Provedor do `hx proxy login` (openai | claude | gemini); "" quando o hx não loga nele.
  loginProvedor: string;
}

export interface UsageRecord {
  timestamp: string;
  provider: string;
  model: string;
  endpoint: string;
  latencyMs: number;
  failed: boolean;
  tokens: { input: number; output: number; reasoning: number; cached: number; total: number };
  conta: string;
}

export interface ModelStats {
  provedor: string;
  modelo: string;
  chamadas: number;
  falhas: number;
  tokensEntrada: number;
  tokensSaida: number;
  tokensCache: number;
  tokensPorSegundo: { n: number; p50: number | null; p95: number | null };
  latenciaMs: { p50: number | null; p95: number | null };
}
