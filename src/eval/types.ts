// SPEC-0013 Q11: tipos da suíte de regressão `hx eval`.

/** Uso de uma ferramenta numa tentativa: chamadas, resultados `ERRO…` e `BLOQUEADO…`. */
export interface ToolStat {
  calls: number;
  erro: number;
  bloqueado: number;
}

/**
 * Um caso da suíte: `evals/<suite>/<id>/{task.md,repo,check.sh}`. `repo` é um arquivo
 * `<repo>@<sha>` (cópia de um repo local, suíte smoke) ou um diretório com a árvore inicial
 * empacotada (Q59, suíte observatorio: o caso não depende de checkout nenhum).
 */
export interface EvalCase {
  id: string;
  dir: string;
  task: string;
  /** Nome do repo (resolvido contra a raiz de repos) e commit fixo; vazios com `repoDir`. */
  repo: string;
  sha: string;
  /** Q59: `<caso>/repo/` empacotado (árvore inicial), ou null quando `repo` é `<repo>@<sha>`. */
  repoDir: string | null;
  /** Q59: `<caso>/reference/` (solução de referência por cima da árvore inicial), ou null. */
  referenceDir: string | null;
  checkPath: string;
  /** Tarefa de UI (`hx run --ui`): a da suíte, a menos que o caso tenha um arquivo `no-ui`. */
  ui: boolean;
  /** `<caso>/overlay/`: sobreposto depois do overlay da suíte (ex.: bug plantado), ou null. */
  overlayDir: string | null;
}

export interface Suite {
  name: string;
  dir: string;
  cases: EvalCase[];
  /** Arquivos sobrepostos à cópia do repo (config do hx, perfis), se houver. */
  overlayDir: string | null;
  /** Tarefa de UI (`hx run --ui`). Padrão true na smoke. */
  ui: boolean;
}

/** O que o agente devolve de uma tentativa (via report do hx). */
export interface AgentResult {
  outcome: string;
  failureClass: string | null;
  usdEquivalent: number;
  tokens: number;
  tokensCached: number;
  inputTokens: number;
  iterations: number;
  tools: Record<string, ToolStat>;
  runId: string | null;
  /**
   * Q59/M2: veredito do ÚLTIMO evento `review` do run (true = APPROVED); null quando o run não
   * chegou a revisar. Opcional para os agentes falsos dos testes.
   */
  reviewApproved?: boolean | null;
  /** Q59: fim do stderr do `hx run` quando ele não devolveu resumo (run que nem começou). */
  stderrTail?: string;
}

/** Uma linha do JSONL de resultados. */
export interface Attempt extends AgentResult {
  suite: string;
  case: string;
  attempt: number;
  ts: string;
  /** Veredito do oráculo (`check.sh` exit 0). Nunca vem de LLM. */
  pass: boolean;
  oracleExit: number;
  /** Linhas `FALHA` do oráculo (só em tentativa reprovada). */
  oracleFailures?: string[];
  /** Q59/M2: o revisor aprovou e o oráculo reprovou — a aprovação falsa que a suíte mede. */
  falseApproval?: boolean;
  wall_s: number;
  /** Eval por skill (RESEARCH-0004): a skill medida, o braço (com/sem ela no catálogo) e o modelo. */
  skill?: string;
  arm?: "with" | "without";
  model?: string;
}

export type AgentRunner = (
  task: string,
  workdir: string,
  /** `env` soma-se ao ambiente do agente (ex.: o piso de skills do braço no eval por skill). */
  opts: { ui: boolean; env?: Record<string, string> },
) => Promise<AgentResult>;

export interface Workspaces {
  prepare(c: EvalCase): Promise<string>;
  dispose(dir: string): Promise<void>;
}
