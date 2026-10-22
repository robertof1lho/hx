import type { Config } from "../config/index.ts";
import type { DesignContract, DesignReport } from "../design/contract.ts";
import type { HookRegistry } from "../hooks/registry.ts";
import type { Budget, Spend } from "../kernel/budget.ts";
import type { EventLog } from "../kernel/events.ts";
import type { ImageAttachment } from "../kernel/images.ts";
import type { AgentLike } from "../kernel/loop.ts";
import type { ResourcesReport } from "../kernel/resources.ts";
import type { Runner } from "../kernel/runners.ts";
import type { LspHub } from "../lsp/client.ts";
import type { AutoPolicy } from "../permissions/auto.ts";
import type { CriterionVerdict } from "../prompts/review.ts";
import type { RunContext, RunEnvironment } from "../prompts/run-context.ts";
import type { Skill, SkillViewer } from "../skills/loader.ts";
import type { AgentProfile } from "../subagents/profiles.ts";
import type { Tool, ToolRegistry } from "../tools/registry.ts";
import type { WebAccessLedger, WebAccessSummary } from "../tools/web.ts";
// Tipos compartilhados do orquestrador: os resumos que viram `report.json` (`RunSummary`,
// `AgenticSummary`), o estado do contrato de design num run, o estado do caminho legado e a
// posição do agente corrente (pai dos filhos de delegate/spawn_team).
import type { EnvSetup } from "../validation/setup.ts";
import type { WorkerRunnerDeps } from "../workers/runner.ts";
import type { FailureClass, PhaseHistoryEntry } from "../workflows/types.ts";
import type { AgenticIncomplete } from "./agentic-outcome.ts";
import type { ExplorationReport } from "./exploration-report.ts";
import type { ProjectContext } from "./project-context.ts";
import type { RunRecords } from "./run-records.ts";

export interface RunSummary {
  runId: string;
  /** Nome curto do run (src/observability/run-name.ts) e de onde veio. */
  name?: string;
  nameSource?: string;
  outcome: string;
  phase: string;
  correctionLoops: number;
  escalations: number;
  validation: string | null;
  spend: Record<string, unknown>;
  runDir: string;
  /** SPEC-0012 F44: só presente quando há `.ai/design.md` ou a tarefa é de UI. */
  design?: DesignReport;
  /** SPEC-0013 Q08: presente sempre que `outcome ≠ completed`. */
  failureClass?: FailureClass;
  /** SPEC-0013 Q02: status da revisão. */
  review?: { status: string };
  /** SPEC-0013 Q24: run de origem quando este é uma retomada. */
  resumedFrom?: string;
  /** SPEC-0013 Q28: avisos do run (ex.: `yolo`). */
  warnings?: string[];
  /** Trilha S4: fases percorridas por este run (sem o histórico herdado na retomada). */
  phases?: string[];
  /** Mensagem da exceção quando o run falhou antes de o workflow decidir um desfecho. */
  error?: string;
  /** SPEC-0013 Q48: teto efetivo de memória/CPU e se há cgroup. */
  resources?: ResourcesReport;
  /** NET (Q50): acessos à internet do run; ausente quando não houve nenhum. */
  webAccess?: WebAccessSummary;
  /** SPEC-0016 L1: spec alvo (`--spec`) e HEAD no início do run — rastreio da feature. */
  spec?: string;
  baseCommit?: string;
  /** ADR-0030 (emenda 2026-10-09): juízes servidos pela família do implementador (`prefer`). */
  familyDegraded?: FamilyDegradation[];
  /** Emenda ADR-0007: avisos de exploração do run, para comparar os modos de entrega. */
  exploration?: ExplorationReport;
  /** Emenda ADR-0024: com `halted_needs_authority`, o que só um agente com autoridade faz. */
  needsAuthority?: { targets: string[]; reason: string };
  /** ADR-0043: com `halted_no_progress` vindo do ledger, os critérios que não saíram e o motivo. */
  noProgress?: { failing: string[]; reason: string };
  /** ADR-0043: painéis de dois juízes que julgaram neste run (revisão sem independência de família). */
  reviewPanels?: ReviewPanel[];
}

/** Um juiz que julgou sem independência de família (`model_family_degraded`). */
export interface FamilyDegradation {
  agent: string;
  requested: string;
  model: string;
  reason: string;
}

export type ReviewVerdict = {
  approved: boolean;
  notes: string;
  status: string;
  /** ADR-0043: ledger por critério, já validado (reprovação sem evidência vira `met`). */
  criteria?: CriterionVerdict[];
  /** ADR-0043: os dois juízes, quando a revisão rodou degradada e o painel julgou. */
  panel?: ReviewPanel;
};

/** ADR-0043: painel de dois juízes (o degradado e um de outra família). */
export interface ReviewPanel {
  judges: string[];
  verdicts: string[];
}

/** SPEC-0012: estado do contrato de design num run. */
export interface DesignRun {
  contract: DesignContract | null;
  ui: boolean;
  applied: boolean;
  report: DesignReport | null;
}

export interface AgenticSummary {
  runId: string;
  /** Run agêntico de origem quando este é uma retomada (`hx resume`). */
  resumedFrom?: string;
  /** Nome curto do run (src/observability/run-name.ts) e de onde veio. */
  name?: string;
  nameSource?: string;
  outcome: string;
  managerIterations: number;
  spend: Record<string, unknown>;
  runDir: string;
  /** SPEC-0013 Q08: presente sempre que `outcome ≠ completed` (Q52). */
  failureClass?: FailureClass;
  /** SPEC-0013 Q52: o que não foi entregue (commit que falhou, delegações sem nova tentativa ok). */
  incomplete?: AgenticIncomplete;
  /** SPEC-0014 R1: avisos do run (ex.: `gates_empty`), como no `RunSummary`. */
  warnings?: string[];
  resources?: ResourcesReport;
  /** NET (Q50): acessos à internet do run; ausente quando não houve nenhum. */
  webAccess?: WebAccessSummary;
  /** Mensagem final do manager ao operador (critérios e evidência). */
  finalMessage?: string;
  /** ADR-0030 (emenda 2026-10-09): juízes servidos pela família do implementador (`prefer`). */
  familyDegraded?: FamilyDegradation[];
  /** Emenda ADR-0007: avisos de exploração do run, para comparar os modos de entrega. */
  exploration?: ExplorationReport;
}

/** Estado do caminho legado (`runLegacy`), gravado em `state.json`. */
export interface RunState {
  runId: string;
  task: string;
  phase: string;
  correctionLoops: number;
  escalations: number;
  history: { phase: string; ok: boolean; reason: string }[];
}

export const INCONCLUSIVE = new Set(["budget_exceeded", "max_iterations", "interrupted"]);
/** Teto das notas do revisor no evento `review` (o motivo costuma vir no fim). */
export const REVIEW_NOTES_MAX = 4000;

/** Junta blocos de contexto não vazios (a mensagem de usuário inicial do agente). */
export function joinBlocks(...blocks: (string | undefined)[]): string {
  return blocks.filter((b): b is string => Boolean(b?.trim())).join("\n\n");
}

/**
 * SPEC-0013 Q41: contexto do projeto partido pela volatilidade. `stable` (instruções,
 * CONTEXT.md, skills, contrato de design) não muda entre runs; `volatile` (catálogo e pré-carga
 * da wiki) muda com a wiki e com a tarefa. O `<run_context>` entra entre os dois, para que o
 * prefixo em cache vá até o fim dos portões mesmo quando a wiki muda.
 */
export interface ContextBlocks {
  stable: string;
  volatile: string;
  /** P2 (C2): o `<wiki>` inteiro quando `volatile` leva o enxuto (para planner/curator/onboarder). */
  wikiCatalog?: string;
}

/** Mensagem inicial do agente na ordem estável → volátil (a tarefa vem depois, no loop). */
export function withRunContext(ctx: ContextBlocks, runContext: string): string {
  return joinBlocks(ctx.stable, runContext, ctx.volatile);
}

/** `<handoff>`: o histórico de fases (quando há) e o que a fase passou. */
export function phaseHandoff(history: PhaseHistoryEntry[], extra?: string): string | undefined {
  const parts: string[] = [];
  if (history.length) {
    const lines = history.map(
      (h) =>
        `- ${h.phase}: ${h.ok ? "ok" : "failed"} (${h.reason})${h.resumedFrom ? ` [run ${h.resumedFrom}]` : ""}`,
    );
    parts.push(`## Phase history (oldest first)\n${lines.join("\n")}`);
  }
  if (extra?.trim()) parts.push(extra.trim());
  return parts.length ? parts.join("\n\n") : undefined;
}

/** Onde o run está: o que o `<run_context>` dos filhos (delegate/spawn_team) cita como pai. */
export interface RunPositionState {
  workflow: string;
  phase: string;
  agent: string;
}

/** Pedido de `<run_context>` de um agente (`Orchestrator.runContextFor`). */
export interface RunContextRequest {
  workflow: string;
  phase: string;
  profile: AgentProfile;
  budget: Budget;
  tools?: ToolRegistry;
  commands?: RunContext["commands"];
  environment?: RunEnvironment;
  position?: RunContext["position"];
  history?: PhaseHistoryEntry[];
  correctionLoops?: number;
  handoff?: string;
  /** P2 (C4): agente só leitura (`readOnlyView` em `src/prompts/run-context.ts`). */
  readOnly?: boolean;
}

/** Opções de `Orchestrator.runnerFor`: fatia ou orçamento próprio, prazo herdado, worker. */
export interface RunnerOptions {
  fraction?: number;
  budget?: Budget;
  deadline?: number;
  /** Q55: worker usa a política do auto sem gerente (o texto do bloqueio muda). */
  worker?: boolean;
}

/**
 * O que os módulos do orquestrador (workflow, legado, sessão, revisão) usam dele. Valores que
 * mudam durante o run (orçamento, registro, perfis, skills, imagens) são lidos na chamada.
 * Cada módulo recorta o que usa com `Pick`.
 */
export interface OrchestratorWiring {
  readonly cfg: Config;
  readonly log: EventLog;
  readonly spend: Spend;
  readonly runId: string;
  readonly runDir: string;
  readonly hooks: HookRegistry;
  readonly autoPolicy?: AutoPolicy;
  readonly webAccess: WebAccessLedger;
  readonly workerDeps: Pick<WorkerRunnerDeps, "sandboxFor" | "retryDelayMs">;
  readonly context: ProjectContext;
  readonly records: RunRecords;
  /** ADR-0048: janela por modelo para o medidor (`[model_catalog]` > pricing.json). */
  readonly contextWindows: Readonly<Record<string, number>>;
  /** ADR-0038: setup das dependências do run; ausente sem `[setup]`. */
  readonly envSetup?: EnvSetup;
  budget(): Budget;
  llm(): AgentLike;
  registry(): ToolRegistry;
  profiles(): Record<string, AgentProfile>;
  skills(): Record<string, Skill>;
  /** KIT X7: o run começou num merge parado (o `<merge_in_progress>`); dispara `STATE_ROUTES`. */
  mergeInProgress?(): boolean;
  skillsTools(): Tool[];
  /** SPEC-0017: servidores LSP do run; os workers recebem `lsp_*` com o próprio escopo. */
  lspHub(): LspHub | undefined;
  images(): ImageAttachment[];
  position(): RunPositionState;
  withEagerSkills(profile: AgentProfile): AgentProfile;
  toolsOf(profile: AgentProfile): ToolRegistry;
  runnerFor(profile: AgentProfile, depth?: number, opts?: RunnerOptions): Runner;
  budgetFor(opts: { fraction?: number; budget?: Budget }): Budget;
  runContextFor(request: RunContextRequest): string;
  /** ADR-0033: `viewer` = o perfil que vai ler; o catálogo de skills sai filtrado para ele. */
  contextBlock(
    design?: DesignRun,
    task?: string,
    spec?: string,
    viewer?: SkillViewer & { name?: string },
  ): ContextBlocks;
  review(task: string, design?: DesignRun, extra?: string): Promise<ReviewVerdict>;
  noteGatesEmpty(workflow: string): void;
}
