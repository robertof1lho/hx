// Tipos e dependências injetáveis da coleta de sessões ativas (F5d).
// Nada aqui toca /proc, /sys, systemctl, git nem ~/.claude: tudo passa por `SessionDeps`.
import type { RunStage } from "../sources/stage.ts";

export interface Tokens {
  entrada: number;
  saida: number;
  cacheLeitura: number;
  cacheCriacao: number;
}

export interface Recursos {
  cpuPct: number | null;
  memMb: number | null;
  memPicoMb: number | null;
  memMaxMb: number | null;
  processos: number | null;
  fonte: "cgroup" | "proc";
}

export interface SessaoBase {
  id: string;
  projeto: string | null;
  worktree: string | null;
  branch: string | null;
  modelos: string[];
  inicio: string | null;
  ultimaAtividade: string | null;
  duracaoS: number;
  tokens: Tokens;
  tokensPorMin: number;
  recursos: Recursos | null;
  recursosMotivo?: string;
}

export interface SessaoHx extends SessaoBase {
  tipo: "hx";
  tarefa: string;
  /** Nome curto do run (`run_named` ou derivado da tarefa); o painel mostra "projeto · nome". */
  name: string;
  usd: number;
  /** Etapa atual (`▶ etapa (agente)`, mesma regra do `RunSummary.stage`); null com o run pausado. */
  stage: RunStage | null;
  /** Fases concluídas e o `ok` de cada uma (mesma ordem): o mini-trilho do painel. */
  phases: string[];
  phaseOk: boolean[];
  /** Congelado por `hx pause`. */
  paused: boolean;
}

export interface SessaoClaude extends SessaoBase {
  tipo: "claude";
  titulo: string;
  usdEquivalente: number | null;
  /** Modelos usados sem preço (fora do total). `<synthetic>` (custo zero) não entra na lista. */
  modelosSemPreco: string[];
  /** Timestamp da primeira linha do transcrito; `duracaoS` conta só do trecho ativo atual (gap > 30 min reinicia). */
  inicioSessao: string | null;
}

export type Sessao = SessaoHx | SessaoClaude;

export interface Maquina {
  nucleos: number | null;
  cpuPct: number | null;
  memTotalMb: number | null;
  memUsadaMb: number | null;
  load1: number | null;
}

export interface Total {
  ativas: number;
  hx: number;
  claude: number;
  tokensPorMin: number;
  tokens: Tokens;
  usd: number;
  cpuPct: number | null;
  memMb: number | null;
  processos: number;
}

export interface SessionsResponse {
  coletadoEm: string;
  maquina: Maquina;
  total: Total;
  sessoes: Sessao[];
}

export interface SeriesPoint {
  t: number;
  ativas: number;
  tokensPorMin: number;
  usdPorMin: number;
  cpuPct: number | null;
  memMb: number | null;
  porSessao: Record<string, { tokensPorMin: number; cpuPct: number | null; memMb: number | null }>;
}

/** Sessão + valores internos que não fazem parte do contrato da API. */
export interface SessaoColetada {
  sessao: Sessao;
  usdPorMin: number;
  /** Instante (ms) da última atividade; base da ordenação. */
  ultimaMs: number;
}

/** Acesso ao sistema de arquivos (inclui /proc e /sys). Todos os métodos devolvem null em falha. */
export interface SessionFs {
  readText(path: string): string | null;
  /** Bytes de `path` a partir de `offset`; null se não existe. */
  readFrom(path: string, offset: number): Uint8Array | null;
  readLink(path: string): string | null;
  /** Nomes das entradas; null se não for pasta. */
  listDir(path: string): string[] | null;
  stat(path: string): { size: number; mtimeMs: number; isDir: boolean } | null;
}

/** Executa um comando e devolve o stdout; null se falhou (código != 0, não achou, etc.). */
export type CommandRunner = (cmd: string[]) => string | null;

export interface SessionDeps {
  fs?: SessionFs;
  /** Usado para `systemctl --user show`. */
  exec?: CommandRunner;
  /** Usado para `git worktree list --porcelain`. */
  git?: CommandRunner;
}

export interface SessionsSettings {
  claudeProjectsDir: string;
  activeWindowS: number;
  includeClaude: boolean;
}

export interface SessionProject {
  name: string;
  root: string;
}

/**
 * Projetos observados: lista fixa ou função chamada a cada coleta (os configurados mais os que o
 * registro central do hx revela; um projeto novo entra sem reiniciar a API).
 */
export type SessionProjects = SessionProject[] | (() => SessionProject[]);

export function projectsOf(p: SessionProjects): SessionProject[] {
  return typeof p === "function" ? p() : p;
}

export const ZERO_TOKENS: Tokens = { entrada: 0, saida: 0, cacheLeitura: 0, cacheCriacao: 0 };

export function sumTokens(t: Tokens): number {
  return t.entrada + t.saida + t.cacheLeitura + t.cacheCriacao;
}

export const MB = 1024 * 1024;
