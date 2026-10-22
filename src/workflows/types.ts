import type { Config } from "../config/index.ts";
import type { HookRegistry } from "../hooks/registry.ts";
import type { Budget, Spend } from "../kernel/budget.ts";
import type { EventLog } from "../kernel/events.ts";
import type { AgentResult } from "../kernel/loop.ts";
import type { ResourcesReport } from "../kernel/resources.ts";
import type { ToolRegistry } from "../tools/registry.ts";
import type { GateSpec, ValidationReport } from "../validation/gates.ts";
import type { WorkerGrant } from "../workers/capabilities.ts";

export interface PhaseResult {
  ok: boolean;
  reason?: string;
  /** SPEC-0013 Q02: desfecho do run quando esta fase leva a DONE (default `completed`). */
  outcome?: string;
  output?: string;
  artifacts?: Record<string, string>;
}

export interface PhaseHistoryEntry {
  phase: string;
  ok: boolean;
  reason: string;
  /** Trilha S4: entrada herdada do run de origem numa retomada (não entra em `phases`). */
  resumedFrom?: string;
}

export interface WorkerStateEntry {
  workerId: string;
  name: string;
  /** Já redigida pelo runner (F35). */
  task: string;
  profile?: string;
  grantSummary?: string[];
  status: "running" | "completed" | "failed";
  attempt: number;
  retries?: number;
  iterations?: number;
  outcome?: string;
  /** Já redigida pelo runner (F35). */
  cause?: string;
  startedAt: number;
  completedAt?: number;
}

export interface RunState {
  runId: string;
  phase: string;
  history: PhaseHistoryEntry[];
  correctionLoops: number;
  escalations: number;
  artifacts: Record<string, string>;
  data: Record<string, unknown>;
  workers: Record<string, WorkerStateEntry>;
  /** Trilha S4: raiz real do projeto (realpath) gravada no início do run. */
  root?: string;
  /** Trilha S4: HEAD no início do run, atualizado pelos commits do próprio run; `null` sem git. */
  head?: string | null;
}

export interface Ctx {
  readonly cfg: Config;
  readonly input: Record<string, unknown>;
  readonly log: EventLog;
  readonly spend: Spend;
  readonly budget: Budget;
  readonly hooks: HookRegistry;
  readonly registry: ToolRegistry;
  readonly runDir: string;
  agent(
    profileName: string,
    task: string,
    opts?: {
      extraContext?: string;
      fraction?: number;
      budget?: Budget;
      model?: string | null;
      /** O que já aconteceu (falha de portão, notas do revisor, diff): vira `<handoff>`. */
      handoff?: string;
      /**
       * SPEC-0013 Q36: confina as escritas da fase a estes caminhos exatos (relativos à raiz):
       * `write_file`/`edit_file` fora deles e qualquer outra ferramenta que escreve devolvem
       * `BLOCKED:`. Ausente = escrita como sempre.
       */
      writePaths?: string[];
      /**
       * ADR-0032: com `writePaths`, mantém o `run_command` só para estes comandos (sem
       * encadear nem redirecionar). Ausente = `run_command` bloqueado na fase confinada.
       */
      commands?: string[];
      /**
       * D1 (auditoria de desfechos): no limite de exploração sem nenhuma escrita, o agente ganha
       * um turno a mais para escrever (IMPLEMENT/CORRECT). Ausente = encerra no limite.
       */
      explorationLastCall?: boolean;
      /**
       * `false` tira o catálogo `<wiki>` do contexto: agente que não escreve nem cita páginas
       * (passes de revisão, REPRODUCE, SIMPLIFY). Ausente = com catálogo, quando há wiki.
       */
      wiki?: boolean;
    },
  ): Promise<AgentResult>;
  /** `model` sobrescreve o modelo do perfil do worker (ex.: modelo forte ao escalar). */
  worker(
    name: string,
    task: string,
    opts?: { grant?: WorkerGrant; model?: string; handoff?: string },
  ): Promise<AgentResult>;
  /** Portões do config; `specs` (ADR-0032) roda estes no lugar deles, com o mesmo teto. */
  gates(specs?: GateSpec[]): Promise<ValidationReport>;
  sh(cmd: string): Promise<{ exitCode: number; stdout: string; stderr: string }>;
  readonly state: RunState;
}

export interface Phase {
  run(ctx: Ctx): Promise<PhaseResult>;
  next(result: PhaseResult, st: RunState): string | "DONE" | "FAIL";
}

export interface Workflow {
  name: string;
  describe: string;
  input: Record<string, unknown>;
  profiles?: string[];
  /** SPEC-0012: tarefa de UI — recebe o contrato de design inteiro (`.ai/design.md`). */
  ui?: boolean;
  /** ADR-0020: `input.spec` é a spec a FECHAR (status sai de `proposta`) ao concluir. */
  closesSpec?: boolean;
  initial: string;
  /**
   * SPEC-0013 Q36: fase de partida conforme a entrada (ex.: `plan: true` → PLAN). Só num run
   * novo (histórico vazio, ainda em `initial`); ausente = `initial`.
   */
  entry?(input: Record<string, unknown>, cfg?: Config): string;
  phases: Record<string, Phase>;
}

export interface WorkflowSummary {
  runId: string;
  workflow: string;
  outcome: string;
  phases: string[];
  spend: Record<string, unknown>;
  runDir: string;
  artifacts: Record<string, string>;
  /** SPEC-0013 Q08: presente sempre que `outcome ≠ completed`. */
  failureClass?: FailureClass;
  /** SPEC-0013 Q02: status da revisão (`approved`, `skipped`, `disabled`, `inconclusive`…). */
  review?: { status: string };
  /** SPEC-0013 Q48: teto efetivo e se há cgroup (ausente sem governo de recursos). */
  resources?: ResourcesReport;
}

/** SPEC-0013 Q08: classe de falha de um run que não terminou `completed`. */
export type FailureClass = "provider" | "config" | "env" | "agent" | "budget" | "user";

/** SPEC-0013 Q08: desfecho (sem exceção) → classe de falha. `completed` → undefined. */
export function failureClassOf(outcome: string): FailureClass | undefined {
  if (outcome === "completed") return undefined;
  // `budget_exceeded`: motivo cru do gerente no `--agentic` (Q52, A43).
  if (outcome === "halted_budget" || outcome === "time_limit" || outcome === "budget_exceeded")
    return "budget";
  if (outcome === "halted_user") return "user";
  if (outcome === "halted_resources") return "env";
  // p2-oom: o registro fecha o run cujo processo morreu (OOM, máquina desligada) — ambiente.
  if (outcome === "halted_killed") return "env";
  // SPEC-0013 Q51 (A37): nada se moveu no run — processo, ferramenta ou provedor travado.
  if (outcome === "halted_idle") return "env";
  // Emenda ADR-0024: a correção depende de autoridade que o run não tem (sem gerente, `main`
  // sem `authority`) — resolve-se na configuração do run, não no agente.
  if (outcome === "halted_needs_authority") return "config";
  return "agent";
}

/** SPEC-0013 Q08: classe de um erro HTTP/rede do proxy (status null = sem resposta). */
export function llmFailureClass(status: number | null): FailureClass {
  if (status === 400 || status === 401 || status === 403 || status === 404) return "config";
  return "provider";
}
