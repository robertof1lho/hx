import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import {
  type Config,
  INSTRUCTIONS_MAX_BYTES,
  globalConfigDir,
  memoryActive,
  remapProfileModels,
} from "../config.ts";
import {
  DESIGN_PATH,
  type DesignContract,
  type DesignReport,
  designCatalog,
  designContext,
  designReport,
  isApplicable,
  loadDesignContract,
  readAllowed,
  uiReviewChecklist,
} from "../design/contract.ts";
import { attachDeclarativeHooks } from "../hooks/declarative.ts";
import { loadHooks } from "../hooks/loader.ts";
import { HookRegistry } from "../hooks/registry.ts";
import { type Budget, BudgetExceeded, Spend, childBudgetFrom } from "../kernel/budget.ts";
import type { EventSubscriber } from "../kernel/events.ts";
import { EventLog } from "../kernel/events.ts";
import { IDLE_ABORT_REASON, haltOutcome, watchIdle } from "../kernel/idle.ts";
import { type ImageAttachment, imageMeta } from "../kernel/images.ts";
import { LLMClient, LLMError, authHeaders } from "../kernel/llm.ts";
import { type AgentLike, AgentLoop } from "../kernel/loop.ts";
import { selectExecutorModel } from "../kernel/models.ts";
import { type PreflightResult, modelChains, preflight } from "../kernel/preflight.ts";
// paridade: reference/harness/orchestrator/machine.py (só a máquina determinística da Fase 1)
// A máquina de estados. É código determinístico — nenhum LLM decide o fluxo.
//   IMPLEMENT → VALIDATE → (falhou? CORRECT ↺) → REVIEW → (reprovou? CORRECT ↺) → REPORT
import { setLogPayloads } from "../kernel/redact.ts";
import { type ResourceGuard, type ResourcesReport, admitRun } from "../kernel/resources.ts";
import { ApiClaudeRunner, ClaudeAgentRunner, type Runner } from "../kernel/runners.ts";
import {
  SNAPSHOT_DIR,
  checkpointSnapshot,
  sealSnapshot,
  takeSnapshot,
} from "../kernel/snapshot.ts";
import { McpHub } from "../mcp/client.ts";
import { MemoryHttpClient } from "../memory/client.ts";
import { MemoryExporter, SESSION_RECORDS_FILE } from "../memory/exporter.ts";
import { memoryTools } from "../memory/tools.ts";
import { LangfuseExporter } from "../observability/langfuse.ts";
import { attachRunIndex } from "../observability/run-index.ts";
import { buildOperations } from "../operations/factory.ts";
import { aiJailVersion, jailAvailable, jailVersionStatus } from "../operations/jail.ts";
import { AutoPolicy, authorizeTool } from "../permissions/auto.ts";
import type { PermissionMode } from "../permissions/mode.ts";
import { newFilesBlock, parseVerdict, reviewRequest } from "../prompts/review.ts";
import {
  type RunContext,
  type RunEnvironment,
  type RunGate,
  SPEC_GATES,
  WIKI_GATE,
  buildRunContext,
  childPosition,
  configGates,
  describePosition,
  environmentOf,
  runBudget,
  taskBlock,
  withNetworkAccess,
  workerEnvironment,
} from "../prompts/run-context.ts";
import {
  type Skill,
  catalog,
  loadSkills,
  missingEagerSkills,
  skillTools,
} from "../skills/loader.ts";
import { type AgentProfile, loadProfiles, profileTools } from "../subagents/profiles.ts";
import { agenticTools } from "../tools/agentic.ts";
import { Sandbox, fsTools } from "../tools/fs.ts";
import { inspectTools } from "../tools/inspect.ts";
import { mcpTools } from "../tools/mcp.ts";
import { noteTools } from "../tools/notes.ts";
import { type Tool, ToolRegistry } from "../tools/registry.ts";
import { searchTools } from "../tools/search.ts";
import { shellTools } from "../tools/shell.ts";
import { subagentTools } from "../tools/subagent.ts";
import { teamTools } from "../tools/team.ts";
import { WebAccessLedger, type WebAccessSummary, proxyPorts, webTools } from "../tools/web.ts";
import { type ValidationReport, noGates, runGates } from "../validation/gates.ts";
import { buildBriefing } from "../wiki/briefing.ts";
import { startWikiRun } from "../wiki/gate.ts";
import { type WorkerGrant, resolveWorkerCapabilities } from "../workers/capabilities.ts";
import { loadWorkerPolicies, workersPolicyPath } from "../workers/config.ts";
import { type WorkerRunnerDeps, prepareRunStart, runWorker } from "../workers/runner.ts";
import { agentOutcome, correctionInstruction, implementWorkflow } from "../workflows/implement.ts";
import { WorkflowRegistry, loadProjectWorkflows } from "../workflows/registry.ts";
import {
  assertRunId,
  checkResumeOrigin,
  createRunState,
  exceptionClass,
  loadResumeState,
  markPriorHistory,
  resumeHandoff,
  runOrigin,
  runWorkflow,
  seedSpend,
} from "../workflows/runner.ts";
import { specWorkflow } from "../workflows/spec.ts";
import {
  type Ctx,
  type FailureClass,
  type PhaseHistoryEntry,
  type Workflow,
  type RunState as WorkflowRunState,
  type WorkflowSummary,
  failureClassOf,
  llmFailureClass,
} from "../workflows/types.ts";
import { type AgenticIncomplete, AgenticLedger } from "./agentic-outcome.ts";
import {
  type RepoDiff,
  formatDiff,
  interruptedToolCall,
  interruptedToolNote,
  repoDiff,
  untrackedFiles,
} from "./handoff.ts";
import { AgentSession, type Cancel, Channel, type Steering } from "./session.ts";

export interface RunSummary {
  runId: string;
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
}

type ReviewVerdict = { approved: boolean; notes: string; status: string };

/** SPEC-0012: estado do contrato de design num run. */
interface DesignRun {
  contract: DesignContract | null;
  ui: boolean;
  applied: boolean;
  report: DesignReport | null;
}

export interface AgenticSummary {
  runId: string;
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
}

interface RunState {
  runId: string;
  task: string;
  phase: string;
  correctionLoops: number;
  escalations: number;
  history: { phase: string; ok: boolean; reason: string }[];
}

const INCONCLUSIVE = new Set(["budget_exceeded", "max_iterations", "interrupted"]);
/** Teto das notas do revisor no evento `review` (o motivo costuma vir no fim). */
const REVIEW_NOTES_MAX = 4000;

/** Junta blocos de contexto não vazios (a mensagem de usuário inicial do agente). */
function joinBlocks(...blocks: (string | undefined)[]): string {
  return blocks.filter((b): b is string => Boolean(b?.trim())).join("\n\n");
}

/** Onde o run está: o que o `<run_context>` dos filhos (delegate/spawn_team) cita como pai. */
interface RunPositionState {
  workflow: string;
  phase: string;
  agent: string;
}

export class Orchestrator {
  readonly cfg: Config;
  readonly runId: string;
  readonly runDir: string;
  readonly log: EventLog;
  readonly spend: Spend;
  /**
   * Tetos do run: `[budget]`; no `--agentic`, `[budget_agentic]` (Q52, A40) — vale para o
   * gerente e para a fatia de cada filho de `delegate`/`spawn_team`.
   */
  budget: Budget;
  readonly yolo: boolean;
  /** SPEC-0013 Q55: modo de permissão efetivo (`[permissions].mode` ou `--permission-mode`). */
  readonly permissionMode: PermissionMode;
  /** Q55: política do modo auto (piso, classes, autorizações do gerente); ausente no strict. */
  readonly autoPolicy?: AutoPolicy;
  /** SPEC-0013 Q28: avisos gravados no report (`yolo` só com `--unsafe-yolo`). */
  readonly warnings: string[];
  /** NET (Q50): `web_access` do run, resumido no report. */
  private readonly webAccess = new WebAccessLedger();
  private readonly resources?: ResourceGuard;
  private resumedFrom?: string;
  /** SPEC-0015 I1: imagens da tarefa — vão na 1ª mensagem do `main`/`manager`. */
  private images: ImageAttachment[] = [];
  /** SPEC-0016 L1: `--spec` do run e HEAD no início (gravados no report). */
  private runSpec?: string;
  private baseCommit?: string;
  /** SPEC-0013 Q25: repositório sombra do snapshot deste run (para o selo final). */
  private snapshotGitDir?: string;
  /** SPEC-0015 C1: cancela o assinante do `phase_done` que grava o checkpoint de cada fase. */
  private stopCheckpoints?: () => void;
  /** Trilha R8: interrupção externa do run (SIGINT/SIGTERM do `hx run` headless). */
  private readonly interruption = new AbortController();
  readonly hooks: HookRegistry;
  llm: AgentLike;
  /** Quantas sessões interativas este processo já abriu (sessionId distinto). */
  private sessionCount = 0;
  skills: Record<string, Skill>;
  profiles: Record<string, AgentProfile>;
  registry: ToolRegistry;
  workflows: WorkflowRegistry;
  private skillsToolsList: Tool[] = [];
  exporter?: { waitForPending(): Promise<void> };
  /** SPEC-0013 Q49: fechamento da sessão do ai-memory em curso ao fim da run. */
  memoryExporter?: { waitForPending(): Promise<void> };
  /** SPEC-0015 M1: servidores MCP de terceiros que subiram (`[[mcp.servers]]`). */
  mcpHub?: McpHub;
  private readonly workerDeps: Pick<WorkerRunnerDeps, "sandboxFor" | "retryDelayMs">;
  /** Última posição de agente iniciada pelo orquestrador (pai dos filhos de delegate/team). */
  private position: RunPositionState = { workflow: "implement", phase: "IMPLEMENT", agent: "main" };
  /** A run tem wiki ativa (o portão `wiki-regressao` roda). */
  private wikiOn = false;

  constructor(
    cfg: Config,
    opts: {
      yolo?: boolean;
      echo?: boolean;
      subscribers?: EventSubscriber[];
      hooks?: HookRegistry;
      /** Costura de teste/integração: sandbox e backoff dos workers (default ai-jail). */
      workerDeps?: Pick<WorkerRunnerDeps, "sandboxFor" | "retryDelayMs">;
      /** SPEC-0013 Q48: governo de recursos do comando (só `hx run`/`resume` passam). */
      resources?: ResourceGuard;
      /** SPEC-0013 Q55: `hx run --permission-mode` sobrepõe `[permissions].mode`. */
      permissionMode?: PermissionMode;
      /** SPEC-0013 Q56: runId decidido por quem lança (`hx_start` do MCP via `--run-id`). */
      runId?: string;
    } = {},
  ) {
    if (opts.runId !== undefined) assertRunId(opts.runId);
    this.cfg = cfg;
    this.resources = opts.resources;
    // Payload de LLM pelo config do projeto (padrão ligado; a variável de ambiente vence).
    setLogPayloads(cfg.observability.logPayloads);
    this.workerDeps = opts.workerDeps ?? {};
    const stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15); // 20260902T123456
    this.runId = opts.runId ?? `${stamp}-${crypto.randomUUID().replace(/-/g, "").slice(0, 6)}`;
    this.runDir = join(cfg.runsDir, this.runId);
    this.log = new EventLog(this.runDir, {
      echo: opts.echo ?? true,
      subscribers: opts.subscribers ?? [],
    });
    // Registro central (observatório): todo run, headless ou não, fica achável fora do projeto.
    attachRunIndex(this.log, { home: globalConfigDir(), projectRoot: cfg.projectRoot });
    // SPEC-0015 H1/H2: `[[hooks]]` declarativos observam o EventLog (shell pelas operações do run).
    attachDeclarativeHooks(this.log, cfg.declarativeHooks ?? [], {
      operations: () => buildOperations(cfg.projectRoot, cfg.operations),
    });
    this.spend = new Spend();
    this.budget = cfg.budget;
    this.yolo = opts.yolo ?? false;
    // Q31.1: backend efetivo local = ferramentas do agente sem sandbox.
    this.warnings = [
      ...(this.yolo ? ["yolo"] : []),
      ...(cfg.operations.backend === "local" ? ["unsandboxed_run"] : []),
      // ai-jail fora da versão validada: a postura real de rede/credencial pode ser outra.
      ...(cfg.operations.backend === "jail" &&
      jailAvailable() &&
      !jailVersionStatus(aiJailVersion()).validated
        ? ["ai_jail_unvalidated"]
        : []),
    ];
    // SPEC-0014 R6/R7: partida do run — opt-in de workers sem jail nos avisos, limpeza de órfãos.
    prepareRunStart(cfg.projectRoot, this.log, this.warnings);
    this.hooks = opts.hooks ?? new HookRegistry();
    this.permissionMode = opts.permissionMode ?? cfg.permissions.mode;
    if (this.permissionMode === "auto") {
      this.autoPolicy = new AutoPolicy(this.log, {
        allowPrefixes: this.yolo ? [] : cfg.allowCommands,
        // no ssh/container, a raiz onde os comandos rodam é a remota
        projectRoot: cfg.operations.root || cfg.projectRoot,
      });
      // Q55 (A51): fora do jail a barreira é só o piso.
      if (cfg.operations.backend !== "jail") this.warnings.push("auto_without_jail");
    }
    // Roteamento opt-in: sem [model_pools].executor vale models.main, como antes.
    const selection = selectExecutorModel(cfg);
    if (selection) this.log.emit("model_selected", { ...selection });
    this.llm = new LLMClient({
      baseUrl: cfg.llm.baseUrl,
      apiKey: process.env[cfg.llm.apiKeyEnv] ?? "",
      authHeader: cfg.llm.authHeader,
      extraHeaders: cfg.llm.extraHeaders,
      defaultModel: selection?.model ?? cfg.models.main ?? "gpt-5.5",
      fallbackModels: cfg.fallbackModels,
      prices: cfg.prices,
      quotaMap: cfg.quota,
      timeout: cfg.llm.timeoutS * 1000,
      // Q54: llm_retry, model_fallback e cost_unknown chegam ao events.jsonl (antes, sem sink,
      // nenhum desses eventos saía do cliente).
      onEvent: (type, data) => this.log.emit(type, data),
    });
    this.skills = loadSkills(cfg.skillsDirs);
    // SPEC-0014 G4: `[models.profiles]` remapeia o modelo de um perfil sem copiar o arquivo.
    this.profiles = remapProfileModels(loadProfiles(cfg.agentsDirs), cfg.modelProfiles);
    this.registry = new ToolRegistry();
    this.workflows = new WorkflowRegistry();
    this.workflows.register(implementWorkflow);
    this.workflows.register(specWorkflow);
    this.rebuildRegistry();
  }

  static async create(
    cfg: Config,
    opts: {
      yolo?: boolean;
      echo?: boolean;
      subscribers?: EventSubscriber[];
      resources?: ResourceGuard;
      permissionMode?: PermissionMode;
      runId?: string;
    } = {},
  ): Promise<Orchestrator> {
    // Antes de qualquer efeito (exportadores, memória): runId ruim não deixa rastro.
    if (opts.runId !== undefined) assertRunId(opts.runId);
    const subscribers: EventSubscriber[] = [...(opts.subscribers ?? [])];
    let langfuseExporter:
      | { subscriber: EventSubscriber; waitForPending(): Promise<void> }
      | undefined;
    // Antes do exportador: ele decide na construção se manda prompts e respostas.
    setLogPayloads(cfg.observability.logPayloads);
    if (cfg.observability.enabled) {
      langfuseExporter = await LangfuseExporter.fromConfig(cfg);
      subscribers.push(langfuseExporter.subscriber);
    }
    let memoryExporter: MemoryExporter | undefined;
    if (memoryActive(cfg.memory)) {
      const client = new MemoryHttpClient(
        cfg.memory.url,
        process.env[cfg.memory.tokenEnv] ?? "",
        fetch,
        { projectExplicit: cfg.memory.projectExplicit },
      );
      // SPEC-0013 Q49: o fim da run fecha a sessão e deixa o registro em memory-sessions.jsonl.
      memoryExporter = new MemoryExporter(client, {
        ...cfg.memory,
        recordsPath: join(cfg.runsDir, SESSION_RECORDS_FILE),
      });
      subscribers.push(memoryExporter.subscriber);
    }
    const hooks = await loadHooks(cfg.hooksDir, cfg, cfg.hooksEnabled);
    const orchestrator = new Orchestrator(cfg, { ...opts, subscribers, hooks });
    // SPEC-0013 Q43: falha de exportação vira `memory_export_failed` no events.jsonl da run.
    memoryExporter?.onFailure((kind, fields) => orchestrator.log.emit(kind, fields));
    orchestrator.memoryExporter = memoryExporter;
    // Q49.5: ligada sem projeto explícito, a memória não roda — e o events.jsonl diz por quê.
    if (cfg.memory.enabled && !cfg.memory.projectExplicit) {
      orchestrator.log.emit("memory_skipped", { reason: "project_implicit" });
    }
    if (langfuseExporter) {
      orchestrator.exporter = langfuseExporter;
    }
    try {
      await loadProjectWorkflows(cfg.workflowsDir, cfg.workflowsEnabled, orchestrator.workflows);
    } catch (e) {
      // SPEC-0014 R3: falhou depois de o run existir — o run não fica "em andamento":
      // `run_end` com `failureClass` (padrão `config`) antes de a exceção subir à CLI.
      if (existsSync(orchestrator.runDir)) {
        const own = exceptionClass(e);
        orchestrator.log.emit("run_end", {
          runId: orchestrator.runId,
          outcome: "halted_config",
          failureClass: own === "agent" ? "config" : own,
          error: e instanceof Error ? e.message : String(e),
        });
      }
      throw e;
    }
    // SPEC-0015 M1: servidor que não sobe vira `mcp_server_failed` e o run segue sem ele.
    if (cfg.mcp.servers?.length) {
      orchestrator.mcpHub = await McpHub.connect(cfg.mcp.servers, {
        log: orchestrator.log,
        cwd: cfg.projectRoot,
      });
      orchestrator.rebuildRegistry();
    }
    return orchestrator;
  }

  /**
   * Trilha R8: interrompe o run em curso de forma ordeira — o agente para na próxima
   * iteração (ou ao fim da tool em curso), o workflow encerra em `halted_user` na fronteira
   * de fase, e report/state/selo do snapshot são gravados como em qualquer fim de run.
   */
  interrupt(signal: string): void {
    if (this.interruption.signal.aborted) return;
    this.log.emit("run_interrupted", { signal });
    this.interruption.abort();
  }

  /**
   * SPEC-0013 Q51: watchdog ocioso do run. Sem nenhum evento por `limitSeconds`, emite
   * `idle_limit` e para o run pelo caminho do S1 (aborta o fetch em curso, mata runners e
   * grupos de processo), com o motivo que vira `halted_idle`. Devolve o desarme.
   */
  private armIdle(limitSeconds: number): () => void {
    return watchIdle(this.log, limitSeconds, (info) => {
      if (this.interruption.signal.aborted) return;
      this.log.emit("idle_limit", { ...info });
      this.interruption.abort(IDLE_ABORT_REASON);
    });
  }

  /**
   * Ferramentas do perfil; no modo auto, perfil com `authority: true` ganha `authorize`
   * (Q55) — fora do frontmatter, porque só existe nesse modo.
   */
  toolsOf(profile: AgentProfile): ToolRegistry {
    const tools = profileTools(this.registry, profile);
    if (!this.autoPolicy || profile.authority !== true || profile.runtime !== "model") return tools;
    const out =
      tools === this.registry
        ? new ToolRegistry(this.registry.names().map((n) => this.registry.get(n) as Tool))
        : tools;
    out.add(authorizeTool(this.autoPolicy, profile.name));
    return out;
  }

  // ---------- fiação ----------
  withEagerSkills(profile: AgentProfile): AgentProfile {
    if (!profile.eagerSkills.length) return profile;
    const blocks: string[] = [];
    for (const name of profile.eagerSkills) {
      const skill = this.skills[name];
      if (!skill) continue; // SPEC-0013 Q10: avisado uma vez por run em eagerPreflight()
      blocks.push(`<skill name="${skill.name}">\n${skill.body}\n</skill>`);
    }
    if (!blocks.length) return profile;
    return { ...profile, systemPrompt: `${profile.systemPrompt}\n\n${blocks.join("\n\n")}` };
  }

  /**
   * SPEC-0013 Q10: eager skills ausentes viram UM evento por run, antes da primeira
   * fase. Devolve true quando `[skills].strict_eager` manda abortar.
   */
  private eagerPreflight(): boolean {
    const missing = missingEagerSkills(this.profiles, this.skills);
    if (!missing.length) return false;
    this.log.emit("eager_skill_missing", { missing, strict: this.cfg.strictEager });
    return this.cfg.strictEager;
  }

  runnerFor(
    profile: AgentProfile,
    depth = 0,
    opts: {
      fraction?: number;
      budget?: Budget;
      deadline?: number;
      /** Q55: worker usa a política do auto sem gerente (o texto do bloqueio muda). */
      worker?: boolean;
    } = {},
  ): Runner {
    const budget =
      opts.budget ??
      (opts.fraction === undefined
        ? this.budget
        : childBudgetFrom(this.budget, this.spend, opts.fraction));
    if (profile.runtime === "claude_agent") {
      return new ClaudeAgentRunner(this.log, this.spend, budget, {
        cwd: this.cfg.projectRoot,
        // Trilha S1: a interrupção do run mata o `claude -p` em curso.
        cancel: this.interruption.signal,
        ...(opts.deadline !== undefined ? { deadline: opts.deadline } : {}),
      });
    }
    if (profile.runtime === "claude_api") {
      return new ApiClaudeRunner(this.log, this.spend, budget, {
        cwd: this.cfg.projectRoot,
        // Trilha S1: a interrupção do run mata o `claude -p` em curso.
        cancel: this.interruption.signal,
        ...(opts.deadline !== undefined ? { deadline: opts.deadline } : {}),
      });
    }
    return new AgentLoop(this.llm, this.log, this.spend, budget, {
      depth,
      hooks: this.hooks,
      // Trilha R8: o agente para (reason `interrupted`) e a tool em curso recebe o abort.
      cancel: this.interruption.signal,
      compaction: this.cfg.compaction,
      // Q55: o modo auto vale para o agente principal, o gerente, os filhos e os workers.
      ...(this.autoPolicy
        ? { permissions: opts.worker ? this.autoPolicy.withAllowlist([]) : this.autoPolicy }
        : {}),
      // SPEC-0013 Q20.3: filho de delegate/spawn_team herda o prazo do pai.
      ...(opts.deadline !== undefined ? { deadline: opts.deadline } : {}),
    });
  }

  rebuildRegistry(): void {
    const ops = buildOperations(this.cfg.projectRoot, this.cfg.operations);
    const sandbox = new Sandbox(ops);
    const reg = new ToolRegistry();
    for (const t of fsTools(sandbox, { onEdit: this.cfg.onEdit ?? [] })) reg.add(t);
    for (const t of searchTools(sandbox)) reg.add(t);
    for (const t of shellTools(sandbox, this.cfg.allowCommands, { yolo: this.yolo })) reg.add(t);
    for (const t of noteTools(this.runDir)) reg.add(t);
    for (const t of inspectTools(this.runDir)) reg.add(t);
    if (memoryActive(this.cfg.memory)) {
      const client = new MemoryHttpClient(
        this.cfg.memory.url,
        process.env[this.cfg.memory.tokenEnv] ?? "",
      );
      for (const t of memoryTools(client, this.cfg.memory.project)) reg.add(t);
    }
    // NET: no registry do run, mas `profileTools` só as entrega a perfil com `network: open`.
    for (const t of webTools({
      log: this.log,
      ledger: this.webAccess,
      blockedPorts: proxyPorts(this.cfg.llm.baseUrl),
    }))
      reg.add(t);
    // SPEC-0015 M1: `mcp__<servidor>__<ferramenta>`, fora do jail como o ai-memory; só chegam a
    // perfil que as lista (`profileTools`). Os filhos stdio morrem no fim do run (`McpHub`).
    for (const t of mcpTools(this.mcpHub?.servers ?? [])) reg.add(t);
    this.skillsToolsList = skillTools(this.skills, this.cfg.projectRoot);
    for (const t of this.skillsToolsList) reg.add(t);
    for (const t of subagentTools({
      llm: this.llm,
      log: this.log,
      spend: this.spend,
      budget: this.budget,
      depth: 0,
      profiles: this.profiles,
      toolRegistry: reg,
      skillsTools: this.skillsToolsList,
      runnerFactory: (p, d, frac, deadline) => this.runnerFor(p, d, { fraction: frac, deadline }),
      withEagerSkills: (p) => this.withEagerSkills(p),
      runContext: (p, tools) => this.childRunContext(p, tools, "delegate"),
    })) {
      reg.add(t);
    }
    for (const t of agenticTools(this.cfg, this.log)) reg.add(t);
    for (const t of teamTools({
      log: this.log,
      budget: this.budget,
      depth: 0,
      profiles: this.profiles,
      toolRegistry: reg,
      skillsTools: this.skillsToolsList,
      runnerFactory: (p, d, frac, _span, deadline) =>
        this.runnerFor(p, d, { fraction: frac, deadline }),
      withEagerSkills: (p) => this.withEagerSkills(p),
      runContext: (p, tools, isolation) => this.childRunContext(p, tools, "team", isolation),
      // Q30: isolamento por worktree só com backend local (o worktree vive em tmpdir,
      // fora do que ssh/container/jail enxergam). As ferramentas do filho ficam presas
      // ao worktree (Sandbox com realpath), com a mesma política de shell do pai;
      // delegate/spawn_team/agentic ficam fora porque operariam no root comum.
      ...(this.cfg.operations.backend === "local"
        ? {
            worktree: {
              repoRoot: this.cfg.projectRoot,
              toolsFor: (cwd: string) => {
                const wt = new Sandbox(cwd);
                const child = new ToolRegistry();
                for (const t of fsTools(wt, { onEdit: this.cfg.onEdit ?? [] })) child.add(t);
                for (const t of searchTools(wt)) child.add(t);
                for (const t of shellTools(wt, this.cfg.allowCommands, { yolo: this.yolo }))
                  child.add(t);
                for (const t of noteTools(this.runDir)) child.add(t);
                for (const name of reg.names()) {
                  const t = reg.get(name);
                  if (t && (name.startsWith("memory_") || name.startsWith("web_"))) child.add(t);
                }
                return child;
              },
            },
          }
        : {}),
    })) {
      reg.add(t);
    }
    this.registry = reg;
  }

  /** Lê um doc opcional do projeto e o envolve numa tag. Devolve null quando o
   *  arquivo não existe (caso normal) ou é um diretório. */
  private optionalDoc(path: string, tag: string): string | null {
    if (!existsSync(path) || !statSync(path).isFile()) return null;
    const body = readFileSync(path, "utf8").trim();
    if (body === "") return null; // arquivo vazio: tag oca só gasta token
    return `<${tag}>\n${body}\n</${tag}>`;
  }

  /** SPEC-0013 Q37: AGENTS.md hierárquico (`cfg.instructionFiles`) concatenado do mais
   *  geral ao mais específico, com teto de INSTRUCTIONS_MAX_BYTES. Acima do teto o
   *  orçamento vai primeiro ao mais ESPECÍFICO (o de menor escopo, que prevalece): os
   *  arquivos entram inteiros do mais específico para o mais geral enquanto couberem;
   *  o primeiro que não cabe é cortado no fim, e os mais gerais que sobram saem. O
   *  corte vira o evento `instructions_truncated` (uma vez por combinação de
   *  arquivos/tamanho, pois o bloco é remontado a cada fase). */
  private instructionsDoc(): string | null {
    const sections: { path: string; body: string }[] = [];
    // Auditoria R7: um AGENTS.md que é symlink resolvendo para fora da raiz não entra no
    // prompt (vira `instructions_skipped`, uma vez por arquivo/destino).
    const realRoot = realpathSync(this.cfg.projectRoot);
    for (const path of this.cfg.instructionFiles) {
      if (!existsSync(path) || !statSync(path).isFile()) continue;
      const real = realpathSync(path);
      const rel = relative(realRoot, real);
      if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
        const key = `skip:${path}:${real}`;
        if (!this.truncationWarned.has(key)) {
          this.truncationWarned.add(key);
          this.log.emit("instructions_skipped", {
            path: relative(this.cfg.projectRoot, path),
            reason: `symlink resolve para fora da raiz do projeto (${real})`,
          });
        }
        continue;
      }
      const body = readFileSync(path, "utf8").trim();
      if (body !== "") sections.push({ path, body });
    }
    if (sections.length === 0) return null;
    const parts = sections.map((s) =>
      sections.length === 1
        ? s.body
        : `<!-- source: ${relative(this.cfg.projectRoot, s.path)} -->\n${s.body}`,
    );
    const SEP = "\n\n";
    const OPEN = "<project_instructions>\n";
    const CLOSE = "\n</project_instructions>";
    const wrap = (body: string): string => `${OPEN}${body}${CLOSE}`;
    let text = parts.join(SEP);
    // Trilha S5: o teto vale para o bloco inteiro (tags + nota de truncamento), não só
    // para os AGENTS.md concatenados — senão o prompt passa do teto que promete.
    const bytes = Buffer.byteLength(wrap(text));
    if (bytes > INSTRUCTIONS_MAX_BYTES) {
      const note = `\n[... instructions truncated at ${INSTRUCTIONS_MAX_BYTES} bytes; the most specific AGENTS.md was kept first ...]`;
      const room = INSTRUCTIONS_MAX_BYTES - Buffer.byteLength(wrap(note));
      const fit = fitSpecificFirst(parts, room, Buffer.byteLength(SEP));
      const files = sections.map((s) => relative(this.cfg.projectRoot, s.path));
      const key = `${sections.map((s) => s.path).join("|")}:${bytes}`;
      if (!this.truncationWarned.has(key)) {
        this.truncationWarned.add(key);
        this.log.emit("instructions_truncated", {
          bytes,
          limit: INSTRUCTIONS_MAX_BYTES,
          files,
          truncated: fit.cut === null ? null : files[fit.cut],
          omitted: files.slice(0, fit.omitted),
        });
      }
      text = `${fit.kept.join(SEP)}${note}`;
    }
    return wrap(text);
  }

  private readonly truncationWarned = new Set<string>();

  // SPEC-0012: carrega `.ai/design.md` (opcional). Só tarefa de UI com contrato sem
  // diagnósticos aplica o corpo; o resto vê no máximo o catálogo.
  private designRun(ui: boolean): DesignRun {
    const contract = loadDesignContract(this.cfg.projectRoot);
    const applied = ui && isApplicable(contract);
    if (ui && !applied) {
      this.log.emit("design_not_applied", {
        path: DESIGN_PATH,
        diagnostics: contract ? contract.diagnostics.map((d) => d.code) : ["absent"],
      });
    }
    const report = contract || ui ? designReport(contract, applied) : null;
    return { contract, ui, applied, report };
  }

  // F42: worker de UI só recebe o contrato se a política efetiva permite lê-lo.
  private async assertWorkerReadsDesign(
    design: DesignRun,
    name: string,
    grant?: WorkerGrant,
  ): Promise<void> {
    if (!design.applied) return;
    const policy = (await loadWorkerPolicies(this.cfg.projectRoot))[name];
    if (!policy) return; // runWorker reporta o worker inexistente
    if (!readAllowed(resolveWorkerCapabilities(policy, grant).readPaths)) {
      throw new Error(`worker '${name}' de UI não pode ler ${DESIGN_PATH} (read_paths)`);
    }
  }

  // ADR-0020: a wiki lê e escreve `docs/` no disco do harness, então só atua quando as
  // ferramentas veem o mesmo sistema de arquivos (local e jail; ssh/container são remotos),
  // e com `docs/index.md` presente. Fora disso, nada muda.
  private wikiActive(): boolean {
    const { backend } = this.cfg.operations;
    return this.cfg.wiki.enabled && (backend === "local" || backend === "jail");
  }

  /** Marca a run como "com wiki": baseline do lint e spec alvo. `--spec` sem wiki é erro
   *  quando o workflow fecha a spec; nos demais (ex.: `spec`) é só a spec a revisar. */
  private startWiki(state: WorkflowRunState, spec: string | undefined, closes: boolean): void {
    if (spec !== undefined && !/^SPEC-\d{4}$/.test(spec)) {
      throw new Error(`--spec inválido '${spec}' (use SPEC-NNNN)`);
    }
    this.runSpec = spec;
    this.baseCommit = headCommit(this.cfg.projectRoot);
    const run = this.wikiActive()
      ? startWikiRun(this.cfg.projectRoot, closes ? spec : undefined)
      : null;
    this.wikiOn = run !== null;
    if (run) state.data.wiki = run;
    else if (spec !== undefined && closes) {
      throw new Error("--spec exige uma wiki ativa: rode `hx wiki init` (ou ligue [wiki].enabled)");
    } else if (this.cfg.wiki.enabled) {
      this.log.emit("wiki_skip", {
        reason: this.wikiActive() ? "sem docs/index.md" : "ops remotas",
      });
    }
  }

  private contextBlock(
    design: DesignRun = this.designRun(false),
    task?: string,
    spec?: string,
  ): string {
    const parts: string[] = [];
    // AGENTS.md = como agir; CONTEXT.md = vocabulário do domínio. Instruções
    // primeiro, para que o vocabulário chegue já sob as regras do projeto.
    const inst = this.instructionsDoc();
    if (inst) parts.push(inst);
    const ctx = this.optionalDoc(this.cfg.projectContext, "project_context");
    if (ctx) parts.push(ctx);
    // ADR-0020: catálogo da wiki (barato) + páginas nomeadas por ID na tarefa.
    const briefing = this.wikiActive()
      ? buildBriefing(this.cfg.projectRoot, {
          task: task ?? "",
          spec,
          maxPreloadBytes: this.cfg.wiki.maxPreloadBytes,
          maxCatalog: this.cfg.wiki.maxCatalog,
        })
      : null;
    if (briefing) {
      parts.push(briefing.block);
      this.log.emit("wiki_briefing", {
        preloaded: briefing.preloaded,
        bytes: Buffer.byteLength(briefing.block),
      });
    }
    if (design.contract) {
      parts.push(design.applied ? designContext(design.contract) : designCatalog(design.contract));
    }
    // Portões, allowlist e orçamento ficam no `<run_context>` (um fato, um lugar).
    parts.push(`<available_skills>\n${catalog(this.skills)}\n</available_skills>`);
    return parts.join("\n\n");
  }

  // ---------- <run_context> (.ai/PROMPTING.md) ----------

  /** Tetos que o runner do agente usa — o mesmo cálculo de `runnerFor`. */
  private budgetFor(opts: { fraction?: number; budget?: Budget }): Budget {
    if (opts.budget) return opts.budget;
    return opts.fraction === undefined
      ? this.budget
      : childBudgetFrom(this.budget, this.spend, opts.fraction);
  }

  private commandsFor(tools: ToolRegistry): RunContext["commands"] {
    if (!tools.get("run_command")) return null;
    return this.yolo ? "any" : this.cfg.allowCommands;
  }

  private gatesFor(workflow: string): RunGate[] {
    if (workflow === "spec") return [...SPEC_GATES];
    const gates = configGates(this.cfg.gates);
    return this.wikiOn ? [...gates, WIKI_GATE] : gates;
  }

  /** `<handoff>`: o histórico de fases (quando há) e o que a fase passou. */
  private handoffFor(history: PhaseHistoryEntry[], extra?: string): string | undefined {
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

  /**
   * Monta o `<run_context>` de um agente a partir da config real do run e registra a posição
   * (pai dos filhos de delegate/spawn_team).
   */
  runContextFor(o: {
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
  }): string {
    this.position = { workflow: o.workflow, phase: o.phase, agent: o.profile.name };
    const handoff = this.handoffFor(o.history ?? [], o.handoff);
    return buildRunContext({
      workflow: o.workflow,
      phase: o.phase,
      role: o.profile.name,
      position:
        o.position ??
        describePosition({
          workflow: o.workflow,
          phase: o.phase,
          role: o.profile.name,
          reviewEnabled: this.cfg.reviewEnabled,
          maxCorrectionLoops: this.budget.maxCorrectionLoops,
          ...(o.correctionLoops !== undefined ? { correctionLoops: o.correctionLoops } : {}),
        }),
      environment:
        o.environment ??
        withNetworkAccess(environmentOf(this.cfg.operations), o.profile.network ?? "none"),
      commands: o.commands !== undefined ? o.commands : o.tools ? this.commandsFor(o.tools) : null,
      gates: this.gatesFor(o.workflow),
      budget: runBudget(o.profile.maxIterations, o.budget),
      ...(this.permissionMode === "auto"
        ? {
            permissions: {
              mode: "auto" as const,
              authority: o.profile.authority === true,
              agentic: this.autoPolicy?.agentic === true,
            },
          }
        : {}),
      ...(handoff ? { handoff } : {}),
    });
  }

  /** `<run_context>` de um filho de delegate/spawn_team, posicionado na fase do pai. */
  private childRunContext(
    profile: AgentProfile,
    tools: ToolRegistry,
    kind: "delegate" | "team",
    isolation?: "worktree",
  ): string {
    const parent = { ...this.position };
    const fraction =
      kind === "delegate" ? 0.3 : 0.3 / Math.max(1, Object.keys(this.profiles).length - 1);
    const text = this.runContextFor({
      workflow: parent.workflow,
      phase: parent.phase,
      profile,
      tools,
      budget: this.budgetFor({ fraction }),
      position: childPosition(kind, parent, isolation),
    });
    this.position = parent; // o filho não muda a posição do pai
    return text;
  }

  /** SPEC-0015 I1: metadados das imagens no evento de início (nunca os dados). */
  private imagesField(): { images?: Record<string, unknown>[] } {
    return this.images.length ? { images: this.images.map(imageMeta) } : {};
  }

  private mainProfile(): AgentProfile {
    const p = this.profiles.main;
    if (!p) throw new Error(`perfil 'main' não encontrado em ${this.cfg.agentsDir}/main.md`);
    return p;
  }

  // SPEC-0011 F29: política de workers inválida falha no startup do run, antes de
  // qualquer modelo/worker. Sem arquivo de política, workers simplesmente não existem.
  private async validateWorkerPolicy(): Promise<void> {
    if (workersPolicyPath(this.cfg.projectRoot)) await loadWorkerPolicies(this.cfg.projectRoot);
  }

  // ---------- workflows declarativos ----------
  async runWorkflow(name: string, input: Record<string, unknown>): Promise<WorkflowSummary> {
    await this.validateWorkerPolicy();
    const state = createRunState(this.runId, this.workflows.get(name).initial);
    const ops = buildOperations(this.cfg.projectRoot, this.cfg.operations);
    const design = this.designRun(this.workflows.get(name).ui === true);
    const taskText = typeof input.task === "string" ? input.task : undefined;
    const spec = typeof input.spec === "string" ? input.spec : undefined;
    this.startWiki(state, spec, this.workflows.get(name).closesSpec === true);
    const context = this.contextBlock(design, taskText, spec);
    state.data.context = context;
    state.data.reviewEnabled = this.cfg.reviewEnabled;
    state.data.reviewer = (task: string, extra?: string) => this.review(task, design, extra);
    const ctx = this.workflowCtx(this.workflows.get(name), state, design, input, ops);
    const untrack = this.registerWorkerStateTracking(state);
    const disarmIdle = this.armIdle(this.budget.maxIdleSeconds);
    this.noteGatesEmpty(name);
    try {
      return await runWorkflow(this.workflows.get(name), ctx, {
        profiles: this.profiles,
        checkpoint: (current) => this.checkpointWorkflow(current),
        preflight: () => this.preflight(),
        ...(this.resources ? { resources: this.resources } : {}),
        signal: this.interruption.signal,
        ...(this.warnings.length ? { warnings: this.warnings } : {}),
      });
    } finally {
      disarmIdle();
      untrack();
      this.writeWorkersReport(state);
      this.writeWebAccessReport();
      this.writeTraceReport();
    }
  }

  /** Ctx de um workflow: agentes e workers recebem o contexto do projeto e o `<run_context>`. */
  private workflowCtx(
    workflow: Workflow,
    state: WorkflowRunState,
    design: DesignRun,
    input: Record<string, unknown>,
    ops: ReturnType<typeof buildOperations>,
  ): Ctx {
    return {
      cfg: this.cfg,
      input,
      log: this.log,
      spend: this.spend,
      budget: this.budget,
      hooks: this.hooks,
      registry: this.registry,
      runDir: this.runDir,
      state,
      agent: async (profileName, instruction, opts = {}) => {
        const base = this.profiles[profileName];
        if (!base)
          throw new Error(
            `perfil '${profileName}' não encontrado em ${this.cfg.agentsDir}/${profileName}.md`,
          );
        const profile = this.withEagerSkills({ ...base, model: opts.model ?? base.model });
        const budget = this.budgetFor(opts);
        const runner = this.runnerFor(profile, 0, { budget });
        const tools = this.toolsOf(profile);
        const runContext = this.runContextFor({
          workflow: workflow.name,
          phase: state.phase,
          profile,
          tools,
          budget,
          history: state.history,
          correctionLoops: state.correctionLoops,
          ...(opts.handoff ? { handoff: opts.handoff } : {}),
        });
        return runner.run(profile, tools, instruction, {
          extraContext: joinBlocks(opts.extraContext ?? (state.data.context as string), runContext),
          // SPEC-0015 I1: cada execução do `main` (inclusive correção) vê as imagens da tarefa.
          ...(profileName === "main" && this.images.length ? { images: this.images } : {}),
        });
      },
      worker: async (name, task, opts = {}) => {
        await this.assertWorkerReadsDesign(design, name, opts.grant);
        return runWorker(
          name,
          // `model` casa com WorkerRunOptions.model (trilha A1); spread condicional evita
          // enviar a chave quando ausente.
          { task, grant: opts.grant, ...(opts.model ? { model: opts.model } : {}) },
          {
            root: this.cfg.projectRoot,
            ops,
            log: this.log,
            profiles: this.profiles,
            skills: this.skills,
            skillsTools: this.skillsToolsList,
            runnerFor: (profile) => this.runnerFor(profile, 0, { worker: true }),
            web: { ledger: this.webAccess, blockedPorts: proxyPorts(this.cfg.llm.baseUrl) },
            extraContext: state.data.context as string,
            gateCommands: this.cfg.gates.filter((g) => g.enabled !== false).map((g) => g.cmd),
            runContext: (profile, capability) =>
              this.runContextFor({
                workflow: workflow.name,
                phase: state.phase,
                profile,
                budget: this.budget,
                environment: workerEnvironment(capability),
                commands: capability.tools.includes("run_command")
                  ? capability.allowCommands
                  : null,
                history: state.history,
                correctionLoops: state.correctionLoops,
                ...(opts.handoff ? { handoff: opts.handoff } : {}),
              }),
            ...this.workerDeps,
          },
        );
      },
      gates: () => runGates(this.cfg.gates, this.cfg.projectRoot, { ops }),
      sh: async (cmd) => {
        const result = await ops.run(cmd, this.cfg.operations.timeout);
        return { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr };
      },
    };
  }

  /**
   * SPEC-0014 R1: sem portão habilitado o run segue, mas emite `gates_empty` e o report
   * grava o aviso. Chamado logo após o `run_start` (o diretório do run só nasce no 1º emit);
   * o workflow `spec` tem portões próprios e fica de fora.
   */
  private noteGatesEmpty(workflow: string): void {
    if (workflow === "spec" || !noGates(this.cfg.gates)) return;
    if (!this.warnings.includes("gates_empty")) this.warnings.push("gates_empty");
    this.log.emit("gates_empty", { workflow, allowNoGates: this.cfg.allowNoGates === true });
  }

  async run(
    task: string,
    opts: { ui?: boolean; spec?: string; workflow?: string; images?: ImageAttachment[] } = {},
  ): Promise<RunSummary> {
    await this.validateWorkerPolicy();
    this.images = opts.images ?? [];
    this.log.emit("run_start", {
      runId: this.runId,
      task,
      budget: { ...this.budget },
      ...this.imagesField(),
    });
    this.noteGatesEmpty(opts.workflow ?? "implement");
    if (this.eagerPreflight()) {
      const st: RunState = {
        runId: this.runId,
        task,
        phase: "IMPLEMENT",
        correctionLoops: 0,
        escalations: 0,
        history: [],
      };
      return this.finish(st, "halted_config", undefined, "config");
    }
    const workflow = this.workflows.get(opts.workflow ?? "implement");
    const state = createRunState(this.runId, workflow.initial);
    return this.execute(workflow, state, task, opts);
  }

  /**
   * SPEC-0013 Q24: `hx resume <runId>` — reabre o run interrompido no início da fase
   * gravada, num run novo (runId próprio), com handoff e spend somado. Recusa run
   * concluído e desfecho não retomável; run em `FAIL` por desfecho retomável (`halted_user`,
   * `time_limit`, `halted_no_progress`…) volta à última fase não concluída (`loadResumeState`).
   * Tarefa/spec/workflow vêm de `state.data.resume` (gravado pelo run).
   * Trilha S4: confere raiz e HEAD gravados (`checkResumeOrigin`); `force` aceita HEAD diferente.
   */
  async resume(originRunId: string, resumeOpts: { force?: boolean } = {}): Promise<RunSummary> {
    assertRunId(originRunId);
    const saved = loadResumeState(join(this.cfg.runsDir, originRunId));
    const meta = saved.state.data.resume as
      | { task?: unknown; spec?: unknown; workflow?: unknown; ui?: unknown }
      | undefined;
    if (!meta || typeof meta.task !== "string")
      throw new Error(`run ${originRunId} não registrou a tarefa; resume indisponível`);
    const unverified = checkResumeOrigin(
      saved,
      runOrigin(this.cfg.projectRoot),
      this.log,
      resumeOpts.force === true,
    );
    if (unverified) this.warnings.push(unverified);
    const opts = {
      ui: meta.ui === true,
      ...(typeof meta.spec === "string" ? { spec: meta.spec } : {}),
      ...(typeof meta.workflow === "string" ? { workflow: meta.workflow } : {}),
    };
    await this.validateWorkerPolicy();
    this.log.emit("run_start", {
      runId: this.runId,
      task: meta.task,
      budget: { ...this.budget },
      resumedFrom: originRunId,
    });
    this.noteGatesEmpty(opts.workflow ?? "implement");
    const workflow = this.workflows.get(opts.workflow ?? "implement");
    seedSpend(this.spend, saved.spend);
    const state: WorkflowRunState = {
      ...markPriorHistory(saved.state, originRunId),
      runId: this.runId,
    };
    const ops = buildOperations(this.cfg.projectRoot, this.cfg.operations);
    const baseHandoff = await resumeHandoff(
      async (cmd) => {
        const r = await ops.run(cmd, this.cfg.operations.timeout);
        return { exitCode: r.exitCode, stdout: r.stdout, stderr: r.stderr };
      },
      originRunId,
      state.phase,
    );
    // SPEC-0015 R1 (D11): a chamada de ferramenta que ficou sem resultado no run de origem.
    const originEvents = join(this.cfg.runsDir, originRunId, "events.jsonl");
    const pending = existsSync(originEvents)
      ? interruptedToolCall(readFileSync(originEvents, "utf8"))
      : null;
    if (pending)
      this.log.emit("resume_interrupted_tool", { agent: pending.agent, tool: pending.tool });
    const handoff = pending ? `${baseHandoff}\n\n${interruptedToolNote(pending)}` : baseHandoff;
    this.log.emit("workflow_resume", {
      runId: this.runId,
      resumedFrom: originRunId,
      phase: state.phase,
    });
    return this.execute(workflow, state, meta.task, opts, { from: originRunId, handoff });
  }

  private async execute(
    workflow: Workflow,
    state: WorkflowRunState,
    task: string,
    opts: { ui?: boolean; spec?: string; workflow?: string },
    resume?: { from: string; handoff: string },
  ): Promise<RunSummary> {
    state.data.resume = {
      task,
      ui: opts.ui === true,
      ...(opts.spec ? { spec: opts.spec } : {}),
      ...(opts.workflow ? { workflow: opts.workflow } : {}),
    };
    if (resume) this.resumedFrom = resume.from;
    // SPEC-0013 Q25: snapshot sombra antes de qualquer mutação do run.
    this.takeSnapshot();
    const design = this.designRun(opts.ui === true);
    this.startWiki(state, opts.spec, workflow.closesSpec === true);
    state.data.context = this.contextBlock(design, task, opts.spec);
    state.data.reviewEnabled = this.cfg.reviewEnabled;
    state.data.reviewer = (originalTask: string, extra?: string) =>
      this.review(originalTask, design, extra);
    const ops = buildOperations(this.cfg.projectRoot, this.cfg.operations);
    const input = opts.spec ? { task, spec: opts.spec } : { task };
    const ctx = this.workflowCtx(workflow, state, design, input, ops);
    const untrack = this.registerWorkerStateTracking(state);
    const disarmIdle = this.armIdle(this.budget.maxIdleSeconds);
    let result: Awaited<ReturnType<typeof runWorkflow>>;
    try {
      result = await runWorkflow(workflow, ctx, {
        profiles: this.profiles,
        checkpoint: (current) => this.checkpointWorkflow(current),
        preflight: () => this.preflight(),
        ...(this.resources ? { resources: this.resources } : {}),
        signal: this.interruption.signal,
        ...(resume ? { resumedFrom: resume.from, resumeHandoff: resume.handoff } : {}),
        ...(this.warnings.length ? { warnings: this.warnings } : {}),
      }).finally(() => {
        disarmIdle();
        untrack();
        this.sealSnapshot();
      });
    } catch (e) {
      // Falha antes de o workflow decidir um desfecho (ex.: perfil exigido ausente): o run
      // fecha com report.json e run_end — senão ficaria "em andamento" para sempre.
      const message = e instanceof Error ? e.message : String(e);
      const failed: RunSummary = {
        runId: this.runId,
        outcome: "failed_exception",
        phase: state.phase,
        correctionLoops: state.correctionLoops,
        escalations: state.escalations,
        validation: null,
        spend: this.spend.toJSON(),
        runDir: this.runDir,
        phases: [],
        failureClass: exceptionClass(e),
        error: message,
      };
      this.decorate(failed);
      writeFileSync(join(this.runDir, "report.json"), JSON.stringify(failed, null, 2), "utf8");
      this.log.emit("run_end", { ...failed });
      throw e;
    }
    const report = state.data.validation as ValidationReport | undefined;
    const summary: RunSummary = {
      runId: this.runId,
      outcome: result.outcome,
      phase: state.phase,
      correctionLoops: state.correctionLoops,
      escalations: state.escalations,
      validation: report ? report.summary() : null,
      spend: this.spend.toJSON(),
      runDir: this.runDir,
      phases: result.phases,
    };
    if (result.failureClass) summary.failureClass = result.failureClass;
    if (result.review) summary.review = result.review;
    if (design.report) summary.design = design.report;
    this.decorate(summary);
    writeFileSync(join(this.runDir, "report.json"), JSON.stringify(summary, null, 2), "utf8");
    this.writeWorkersReport(state);
    this.log.emit("run_end", { ...summary });
    return summary;
  }

  // Implementação anterior mantida isolada durante a migração dos clientes internos.
  private async runLegacy(task: string): Promise<RunSummary> {
    const st: RunState = {
      runId: this.runId,
      task,
      phase: "IMPLEMENT",
      correctionLoops: 0,
      escalations: 0,
      history: [],
    };
    let main = this.withEagerSkills(this.mainProfile());
    let runner: Runner = this.runnerFor(main);
    const tools = this.toolsOf(main);
    const context = this.contextBlock();
    let instruction = taskBlock(task);
    let handoff: string | undefined;
    let report: ValidationReport | undefined;

    this.log.emit("run_start", { runId: this.runId, task, budget: { ...this.budget } });
    this.noteGatesEmpty("implement");

    for (;;) {
      try {
        if (st.phase === "IMPLEMENT" || st.phase === "CORRECT") {
          const runContext = this.runContextFor({
            workflow: "implement",
            phase: st.phase,
            profile: main,
            tools,
            budget: this.budget,
            history: st.history,
            correctionLoops: st.correctionLoops,
            ...(handoff ? { handoff } : {}),
          });
          const result = await runner.run(main, tools, instruction, {
            extraContext: joinBlocks(context, runContext),
          });
          st.history.push({ phase: st.phase, ok: result.ok, reason: result.reason });
          // SPEC-0013 Q01: só `completed` avança (mesma regra do workflow implement).
          const phase = agentOutcome(result);
          if (!phase.ok) {
            const outcome = phase.reason === "budget_exceeded" ? "halted_budget" : phase.reason;
            return this.finish(st, outcome ?? "failed", report);
          }
          st.phase = "VALIDATE";
        } else if (st.phase === "VALIDATE") {
          report = await runGates(this.cfg.gates, this.cfg.projectRoot, {
            ops: buildOperations(this.cfg.projectRoot, this.cfg.operations),
          });
          this.log.emit("validation", { summary: report.summary(), passed: report.passed });
          if (report.passed) {
            st.phase = this.cfg.reviewEnabled ? "REVIEW" : "DONE";
          } else {
            st.phase = "CORRECT_CHECK";
            instruction = correctionInstruction(task);
            handoff = `## Why you are correcting\nThe change failed the deterministic validation.\n\n${report.feedback()}`;
          }
        } else if (st.phase === "CORRECT_CHECK") {
          if (st.correctionLoops >= this.budget.maxCorrectionLoops) {
            if (st.escalations < this.budget.maxModelEscalations) {
              st.escalations += 1;
              st.correctionLoops = 0;
              const strong = this.cfg.models.strong;
              if (strong) {
                main = { ...main, model: strong };
                runner = this.runnerFor(main);
                this.log.emit("escalate_model", { model: strong });
              }
              st.phase = "CORRECT";
            } else {
              return this.finish(st, "halted_max_corrections", report);
            }
          } else {
            st.correctionLoops += 1;
            this.log.emit("correction_loop", { n: st.correctionLoops });
            st.phase = "CORRECT";
          }
        } else if (st.phase === "REVIEW") {
          const verdict = await this.review(task);
          if (verdict.approved && verdict.status !== "approved") {
            st.phase = "DONE";
            return this.finish(st, "completed_unreviewed", report);
          }
          if (verdict.approved) {
            st.phase = "DONE";
          } else {
            instruction = correctionInstruction(task);
            handoff = `## Why you are correcting\nAn independent reviewer REJECTED the change. Their notes, verbatim:\n\n${verdict.notes}`;
            st.phase = "CORRECT_CHECK";
          }
        } else if (st.phase === "DONE") {
          return this.finish(st, "completed", report);
        }
      } catch (e) {
        if (e instanceof BudgetExceeded) {
          this.log.emit("budget_stop", { limit: e.limit });
          return this.finish(st, "halted_budget", report);
        }
        if (e instanceof LLMError) {
          this.log.emit("llm_error", { message: e.message });
          return this.finish(st, "halted_llm_error", report, llmFailureClass(e.status));
        }
        throw e;
      } finally {
        this.checkpoint(st);
      }
    }
  }

  // ---------- modo orquestrador-é-o-modelo (ADR-0006) ----------
  // Sem máquina de estados: um loop só (o 'gerente'), que decide sozinho quando
  // pesquisar, delegar, validar, revisar e commitar. A única garantia que continua
  // em código é a que o `commit` tool impõe por construção. O `Budget` aqui é uma
  // rede de segurança de último recurso (`[budget_agentic]`), não governança de fluxo.
  async runAgentic(
    task: string,
    opts: { images?: ImageAttachment[] } = {},
  ): Promise<AgenticSummary> {
    if (!this.profiles.manager) {
      throw new Error(`perfil 'manager' não encontrado em ${this.cfg.agentsDir}/manager.md`);
    }
    // SPEC-0013 Q52 (A40): o run agêntico inteiro usa `[budget_agentic]`. Antes só o gerente
    // usava; os filhos tiravam a fatia do `[budget]` normal e paravam no `max_llm_calls` dele.
    this.budget = this.cfg.budgetAgentic;
    if (this.autoPolicy) this.autoPolicy.agentic = true;
    this.rebuildRegistry();
    const manager = this.withEagerSkills(this.profiles.manager);
    const runner = this.runnerFor(manager, 0, { budget: this.budget });
    const tools = this.toolsOf(manager);

    this.images = opts.images ?? [];
    this.log.emit("agentic_run_start", {
      runId: this.runId,
      task,
      safetyNet: { ...this.cfg.budgetAgentic },
      ...this.imagesField(),
    });
    this.noteGatesEmpty("agentic");
    if (this.eagerPreflight()) return this.finishAgentic("halted_config", 0);
    if (this.resources && !admitRun(this.resources, (kind, f) => this.log.emit(kind, f))) {
      return this.finishAgentic("halted_resources", 0);
    }

    const disarmIdle = this.armIdle(this.cfg.budgetAgentic.maxIdleSeconds);
    const ledger = new AgenticLedger();
    const unwatch = this.log.subscribe((rec) => ledger.observe(rec));
    // Mesma decisão da SPEC-0005 para o caminho headless de `run()`: um LLMError
    // (proxy fora, chave inválida) vira um `outcome` limpo com report.json escrito,
    // nunca um stack cru. O `finishAgentic` centraliza a escrita do relatório.
    try {
      const runContext = this.runContextFor({
        workflow: "agentic",
        phase: "RUN",
        profile: manager,
        tools,
        budget: this.cfg.budgetAgentic,
      });
      const result = await runner.run(manager, tools, taskBlock(task), {
        extraContext: joinBlocks(this.contextBlock(undefined, task), runContext),
        ...(this.images.length ? { images: this.images } : {}),
      });
      // Trilha S1: interrupção externa fecha como no workflow (`halted_user`); o watchdog
      // ocioso (Q51), em `halted_idle`.
      if (this.interruption.signal.aborted) {
        return this.finishAgentic(haltOutcome(this.interruption.signal), result.iterations);
      }
      if (this.resources?.oomKilled()) {
        this.log.emit("resources_oom", { phase: "RUN", ...this.resources.report });
        return this.finishAgentic("halted_resources", result.iterations);
      }
      // Q52: o gerente terminar bem não basta — o commit final e as delegações decidem.
      if (result.ok) return this.finishAgentic(ledger.verdict(), result.iterations, result.output);
      return this.finishAgentic(
        { outcome: result.reason, incomplete: ledger.incomplete() },
        result.iterations,
        result.output,
      );
    } catch (e) {
      if (this.interruption.signal.aborted) {
        return this.finishAgentic(haltOutcome(this.interruption.signal), 0);
      }
      if (e instanceof LLMError) {
        this.log.emit("llm_error", { message: e.message });
        return this.finishAgentic(
          { outcome: "halted_llm_error", failureClass: llmFailureClass(e.status) },
          0,
        );
      }
      throw e;
    } finally {
      disarmIdle();
      unwatch();
    }
  }

  private finishAgentic(
    end: string | { outcome: string; failureClass?: FailureClass; incomplete?: AgenticIncomplete },
    managerIterations: number,
    finalMessage?: string,
  ): AgenticSummary {
    const { outcome, failureClass, incomplete } = typeof end === "string" ? { outcome: end } : end;
    const web = this.webAccess.summary();
    // Q08: classe sempre que `outcome ≠ completed` (antes só resources/idle tinham).
    const cls = failureClass ?? failureClassOf(outcome);
    const summary: AgenticSummary = {
      runId: this.runId,
      outcome,
      managerIterations,
      spend: this.spend.toJSON(),
      runDir: this.runDir,
      ...(cls ? { failureClass: cls } : {}),
      ...(incomplete ? { incomplete } : {}),
      ...(this.warnings.length ? { warnings: [...this.warnings] } : {}),
      ...(this.resources ? { resources: { ...this.resources.report } } : {}),
      ...(web ? { webAccess: web } : {}),
      // A resposta do manager ao operador (critérios e evidência): o headless e o `hx_report`
      // a mostram, e o observatório a lê do report. Saída para humano, não prompt.
      ...(finalMessage?.trim() ? { finalMessage } : {}),
    };
    writeFileSync(join(this.runDir, "report.json"), JSON.stringify(summary, null, 2), "utf8");
    this.log.emit("agentic_run_end", { ...summary });
    return summary;
  }

  // ---------- sessão interativa (SPEC-0008) ----------
  // O loop do 'manager' fica vivo entre os inputs do usuário. Reaproveita
  // registry, withEagerSkills e o mesmo Budget agêntico do runAgentic.
  openSession(): { session: AgentSession; channel: Channel; unsubscribe: () => void } {
    if (!this.profiles.manager) {
      throw new Error(`perfil 'manager' não encontrado em ${this.cfg.agentsDir}/manager.md`);
    }
    // Q55: a sessão tem gerente — os filhos pedem autorização a ele.
    if (this.autoPolicy) this.autoPolicy.agentic = true;
    const manager = this.withEagerSkills(this.profiles.manager);
    const tools = this.toolsOf(manager);
    const channel = new Channel();
    const forward = (rec: Record<string, unknown>) => channel.putEvent(rec);
    this.log.subscribers.push(forward);
    // Id distinto por sessão viva (observabilidade, débito #5): a 1ª do processo
    // usa o runId puro, as seguintes `#n`. O AgentLoop repassa o sessionId no
    // TraceContext, e o shim recebe langfuseTraceId(sessionId) — a mesma trace.
    this.sessionCount += 1;
    const sessionId = this.sessionCount === 1 ? this.runId : `${this.runId}#${this.sessionCount}`;
    let turns = 0;
    let closed = false;
    const unsubscribe = () => {
      if (!closed) {
        closed = true;
        this.log.emit("session_close", { sessionId, turns });
      }
      const at = this.log.subscribers.indexOf(forward);
      if (at >= 0) this.log.subscribers.splice(at, 1);
    };

    const session = new AgentSession({
      loopFactory: (cancel: Cancel, onChunk: (t: string) => void, steering: Steering) =>
        new AgentLoop(this.llm, this.log, this.spend, this.cfg.budgetAgentic, {
          depth: 0,
          hooks: this.hooks,
          cancel,
          signal: cancel.signal,
          onChunk,
          steering,
          compaction: this.cfg.compaction,
          sessionId,
          ...(this.autoPolicy ? { permissions: this.autoPolicy } : {}),
        }),
      gates: this.cfg.gates,
      ops: buildOperations(this.cfg.projectRoot, this.cfg.operations),
      projectRoot: this.cfg.projectRoot,
      channel,
      profile: manager,
      tools,
      systemPrompt: manager.systemPrompt,
      context: joinBlocks(
        this.contextBlock(),
        this.runContextFor({
          workflow: "session",
          phase: "TURN",
          profile: manager,
          tools,
          budget: this.cfg.budgetAgentic,
        }),
      ),
      maxCorrections: this.budget.maxCorrectionLoops,
    });
    // Envolve send() aqui (e não em session.ts) para marcar o turno no EventLog.
    const send = session.send.bind(session);
    session.send = async (text: string) => {
      turns += 1;
      const turn = turns;
      this.log.emit("session_turn_start", { sessionId, turn, input: text });
      let res: Awaited<ReturnType<AgentSession["send"]>>;
      try {
        res = await send(text);
      } catch (e) {
        this.log.emit("session_turn_end", { sessionId, turn, outcome: "failed", output: "" });
        throw e;
      }
      this.log.emit("session_turn_end", {
        sessionId,
        turn,
        outcome: res.outcome,
        output: res.text,
        gateSummary: res.gateSummary,
      });
      return res;
    };
    this.log.emit("session_open", { runId: this.runId, sessionId, manager: manager.name });
    return { session, channel, unsubscribe };
  }

  async availableModels(): Promise<string[]> {
    const configured = Object.values(this.cfg.models).filter(Boolean);
    try {
      const response = await fetch(`${this.cfg.llm.baseUrl.replace(/\/+$/, "")}/models`, {
        headers: authHeaders(
          process.env[this.cfg.llm.apiKeyEnv] ?? "",
          this.cfg.llm.authHeader,
          this.cfg.llm.extraHeaders,
        ),
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) return [...new Set(configured)];
      const payload = (await response.json()) as { data?: Array<{ id?: string }> };
      const fromProxy = (payload.data ?? [])
        .map((item) => item.id)
        .filter((id): id is string => Boolean(id));
      return [...new Set([...configured, ...fromProxy])].sort();
    } catch {
      return [...new Set(configured)].sort();
    }
  }

  setDefaultModel(model: string): void {
    this.cfg.models.main = model;
    this.llm.defaultModel = model;
    // `openSession`/`runAgentic` constroem o perfil a partir de `profiles.manager`
    // e o `AgentLoop` resolve `profile.model || this.llm.defaultModel`. Se o
    // `manager.md` fixa um `model:`, o default nunca é consultado — então
    // sobrescrevemos o pin também (clone, sem mutar o registry em lugar).
    if (this.profiles.manager) {
      this.profiles.manager = { ...this.profiles.manager, model };
    }
  }

  private async review(task: string, design?: DesignRun, extra?: string): Promise<ReviewVerdict> {
    const base = this.profiles.reviewer;
    if (!base)
      return { approved: true, notes: "(sem perfil de revisor configurado)", status: "skipped" };
    // `||` e não `??`: config.toml traz `reviewer = ""` de propósito (usar o
    // `model:` do próprio perfil, ADR-0013). `??` não cai em string vazia.
    const model = this.cfg.models.reviewer || base.model;
    const ui = design?.applied && design.contract ? design.contract : null;
    // SPEC-0012 §11: revisão de UI (contrato + checklist + diff) tem piso próprio de
    // iterações; o review comum segue com o `max_iterations` do perfil.
    const maxIterations = ui
      ? Math.max(base.maxIterations, this.cfg.uiReviewMaxIterations)
      : base.maxIterations;
    const profile = this.withEagerSkills({ ...base, model, maxIterations });
    const report = ui ? design?.report : undefined;
    const budget = this.budgetFor({ fraction: 0.5 });
    const child: Runner = this.runnerFor(profile, 1, { budget });
    const subset = this.toolsOf(profile);
    // SPEC-0012 §6 / F42: reviewer de UI recebe contrato + checklist; sem poder ler
    // o contrato, falha antes do modelo em vez de omiti-lo em silêncio.
    if (ui && profile.runtime === "model" && profile.tools.length) {
      if (!profile.tools.includes("read_file")) {
        throw new Error(
          `reviewer de UI '${profile.name}' não pode ler ${DESIGN_PATH} (sem read_file)`,
        );
      }
    }
    const uiBlock = ui ? `${designContext(ui)}\n\n${uiReviewChecklist()}` : undefined;
    // SPEC-0013 Q23: diff e --stat calculados via Operations e injetados (com teto);
    // sem isso o revisor gastava > 20 `run_command` procurando o diff.
    const ops = buildOperations(this.cfg.projectRoot, this.cfg.operations);
    // Auditoria Q23: arquivos novos entram no diff; git com falha vira aviso + evento.
    const repo = await repoDiff((cmd) => ops.run(cmd, this.cfg.operations.timeout));
    if (repo.error) this.log.emit("review_diff_unavailable", { error: repo.error });
    const diff = formatDiff(repo);
    // Q57.3: arquivos novos listados à parte, para o revisor recusar os que sobram.
    const fresh = await untrackedFiles((cmd) => ops.run(cmd, this.cfg.operations.timeout));
    const runContext = this.runContextFor({
      workflow: this.position.workflow,
      phase: "REVIEW",
      profile,
      tools: subset,
      budget,
    });
    const res = await child.run(
      profile,
      subset,
      reviewRequest(task, [uiBlock, extra, diff, newFilesBlock(fresh ?? [])]),
      {
        extraContext: runContext,
      },
    );
    // SPEC-0013 Q02 / .ai/PROMPTING.md: APPROVED/REJECTED (e o legado APROVADO/REPROVADO).
    const verdict = parseVerdict(res.output);

    // Revisão que não terminou de forma limpa NÃO reprovou — não concluiu.
    // Os portões determinísticos já passaram: revisão inconclusiva não barra.
    if (!res.ok || INCONCLUSIVE.has(res.reason)) {
      this.log.emit("review_inconclusive", { reason: res.reason, notes: res.output.slice(0, 300) });
      if (report) {
        report.review = {
          checklist: true,
          approved: null,
          status: "inconclusive",
          reason: res.reason || "not_ok",
        };
      }
      return {
        approved: true,
        notes: `(revisão inconclusiva: ${res.reason}; portões determinísticos passaram)`,
        status: "inconclusive",
      };
    }
    if (verdict === null) {
      this.log.emit("review_sem_veredito", { notes: res.output.slice(0, 300) });
      if (report) report.review = { checklist: true, approved: null, status: "no_verdict" };
      return {
        approved: true,
        notes: "(revisor não emitiu APPROVED/REJECTED; portões passaram)",
        status: "no_verdict",
      };
    }
    const approved = verdict;
    if (report) {
      report.review = approved
        ? { checklist: true, approved: true, status: "approved" }
        : { checklist: true, approved: false, status: "rejected" };
    }
    // Notas inteiras (até 4000; a redação central do EventLog vale): o motivo de uma
    // reprovação costuma vir no fim, depois da tabela de critérios — com 400 ele sumia.
    this.log.emit("review", { approved, notes: res.output.slice(0, REVIEW_NOTES_MAX) });
    return { approved, notes: res.output, status: approved ? "approved" : "rejected" };
  }

  /**
   * SPEC-0015 G5: revisão avulsa (`hx review`) — o perfil `reviewer` sobre um diff já
   * calculado (de `--diff a..b` ou `gh pr diff`), não o do working tree. Mesmo modelo,
   * eager skills e prompt da fase REVIEW; mas, ao contrário do `review` do workflow, uma
   * revisão sem veredito devolve `approved: null` (quem chama decide; a CLI falha fechado).
   */
  async reviewDiff(
    task: string,
    diff: RepoDiff,
  ): Promise<{ approved: boolean | null; notes: string; status: string }> {
    const base = this.profiles.reviewer;
    if (!base)
      return { approved: null, notes: "(sem perfil de revisor configurado)", status: "skipped" };
    const model = this.cfg.models.reviewer || base.model;
    const profile = this.withEagerSkills({ ...base, model });
    const budget = this.budgetFor({ fraction: 0.5 });
    const child: Runner = this.runnerFor(profile, 1, { budget });
    const subset = this.toolsOf(profile);
    const runContext = this.runContextFor({
      workflow: "review",
      phase: "REVIEW",
      profile,
      tools: subset,
      budget,
      position: {
        now: "independently review the diff injected in this message (a commit range or a pull request, not necessarily the working tree) against <task>",
        next: "your verdict is printed to the operator and may be posted on the pull request; no agent corrects the change in this run.",
        expects:
          "the first line is exactly APPROVED or REJECTED; below it, the justification in Brazilian Portuguese. On REJECTED, list each problem with file:line and what must change",
      },
    });
    const res = await child.run(profile, subset, reviewRequest(task, [formatDiff(diff)]), {
      extraContext: runContext,
    });
    const verdict = parseVerdict(res.output);
    if (!res.ok || INCONCLUSIVE.has(res.reason)) {
      this.log.emit("review_inconclusive", { reason: res.reason, notes: res.output.slice(0, 300) });
      return {
        approved: null,
        notes: `(revisão inconclusiva: ${res.reason || "not_ok"})\n\n${res.output}`.trim(),
        status: "inconclusive",
      };
    }
    if (verdict === null) {
      this.log.emit("review_sem_veredito", { notes: res.output.slice(0, 300) });
      return { approved: null, notes: res.output, status: "no_verdict" };
    }
    this.log.emit("review", { approved: verdict, notes: res.output.slice(0, REVIEW_NOTES_MAX) });
    return { approved: verdict, notes: res.output, status: verdict ? "approved" : "rejected" };
  }

  /**
   * SPEC-0013 Q08: preflight do proxy só quando o cliente é o LLMClient real
   * (testes e integrações com LLM falso não têm proxy a checar).
   */
  private async preflight(): Promise<PreflightResult> {
    if (!(this.llm instanceof LLMClient)) return { ok: true, skipped: true };
    return preflight({
      baseUrl: this.cfg.llm.baseUrl,
      apiKey: process.env[this.cfg.llm.apiKeyEnv] ?? "",
      apiKeyEnv: this.cfg.llm.apiKeyEnv,
      authHeader: this.cfg.llm.authHeader,
      extraHeaders: this.cfg.llm.extraHeaders,
      // SPEC-0014 G4: cada perfil e papel precisa de ao menos um modelo publicado na cadeia.
      chains: modelChains({
        profiles: this.profiles,
        models: this.cfg.models,
        fallbackModels: this.cfg.fallbackModels,
        defaultModel: this.llm.defaultModel ?? "",
        overrides: this.cfg.models.reviewer ? { reviewer: this.cfg.models.reviewer } : {},
      }),
    });
  }

  private checkpointWorkflow(st: WorkflowRunState): void {
    writeFileSync(
      join(this.runDir, "state.json"),
      JSON.stringify(
        {
          ...st,
          ...(this.resumedFrom ? { resumedFrom: this.resumedFrom } : {}),
          ...(this.warnings.length ? { warnings: [...this.warnings] } : {}),
          spend: this.spend.toJSON(),
        },
        null,
        2,
      ),
      "utf8",
    );
  }

  // SPEC-0011 §7: state.json registra workers a partir dos eventos `worker_*` (já
  // redigidos pelo runner — F35). Devolve o unsubscribe para o fim do run.
  private registerWorkerStateTracking(st: WorkflowRunState): () => void {
    return this.log.subscribe((rec) => {
      const kind = String(rec.kind);
      if (!kind.startsWith("worker_") || typeof rec.workerId !== "string") return;
      const workerId = rec.workerId;
      if (kind === "worker_spawned") {
        st.workers[workerId] = {
          workerId,
          name: String(rec.name),
          task: String(rec.task ?? ""),
          profile: String(rec.profile),
          grantSummary: Array.isArray(rec.grantSummary) ? rec.grantSummary.map(String) : [],
          status: "running",
          attempt: 0,
          retries: 0,
          iterations: 0,
          startedAt: Date.now(),
        };
        this.checkpointWorkflow(st);
        return;
      }
      const entry = st.workers[workerId];
      if (!entry) return;
      if (kind === "worker_started") {
        entry.attempt = Number(rec.attempt) || entry.attempt;
        entry.status = "running";
      } else if (kind === "worker_iteration") {
        entry.iterations = Math.max(entry.iterations ?? 0, Number(rec.iteration) || 0);
        return; // frequente; o próximo marco grava o state
      } else if (kind === "worker_retry_scheduled") {
        entry.retries = (entry.retries ?? 0) + 1;
      } else if (kind === "worker_completed") {
        entry.status = "completed";
        entry.outcome = String(rec.outcome);
        if (typeof rec.iterations === "number") entry.iterations = rec.iterations;
        entry.completedAt = Date.now();
      } else if (kind === "worker_failed") {
        entry.status = "failed";
        entry.cause = String(rec.cause ?? "");
        entry.completedAt = Date.now();
      } else return;
      this.checkpointWorkflow(st);
    });
  }

  /** SPEC-0016 L1: o report de um workflow genérico também leva `spec` e `baseCommit`. */
  private writeTraceReport(): void {
    const path = join(this.runDir, "report.json");
    if ((!this.runSpec && !this.baseCommit) || !existsSync(path)) return;
    const report = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    if (this.runSpec) report.spec = this.runSpec;
    if (this.baseCommit) report.baseCommit = this.baseCommit;
    writeFileSync(path, JSON.stringify(report, null, 2), "utf8");
  }

  /** NET (Q50): o report de um workflow genérico também resume os acessos à internet. */
  private writeWebAccessReport(): void {
    const path = join(this.runDir, "report.json");
    const web = this.webAccess.summary();
    if (!web || !existsSync(path)) return;
    const report = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    report.webAccess = web;
    writeFileSync(path, JSON.stringify(report, null, 2), "utf8");
  }

  // SPEC-0011 §7: resumo de workers numa chave própria do report.json (mescla com
  // o que já foi escrito, para não disputar o formato com outras chaves).
  private writeWorkersReport(st: WorkflowRunState): void {
    const path = join(this.runDir, "report.json");
    if (!existsSync(path)) return;
    const items = Object.values(st.workers).map((w) => ({
      workerId: w.workerId,
      name: w.name,
      profile: w.profile ?? w.name,
      grantSummary: w.grantSummary ?? [],
      status: w.status,
      outcome: w.outcome ?? null,
      cause: w.cause ?? null,
      attempts: w.attempt,
      retries: w.retries ?? 0,
      iterations: w.iterations ?? 0,
      spend: {},
      events: "events.jsonl",
    }));
    const count = (s: string) => items.filter((i) => i.status === s).length;
    const report = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    report.workers = {
      total: items.length,
      completed: count("completed"),
      failed: count("failed"),
      running: count("running"),
      items,
    };
    writeFileSync(path, JSON.stringify(report, null, 2), "utf8");
  }

  private checkpoint(st: RunState): void {
    writeFileSync(
      join(this.runDir, "state.json"),
      JSON.stringify({ ...st, spend: this.spend.toJSON() }, null, 2),
      "utf8",
    );
  }

  private finish(
    st: RunState,
    outcome: string,
    report?: ValidationReport,
    failureClass?: FailureClass,
  ): RunSummary {
    const summary: RunSummary = {
      runId: this.runId,
      outcome,
      phase: st.phase,
      correctionLoops: st.correctionLoops,
      escalations: st.escalations,
      validation: report ? report.summary() : null,
      spend: this.spend.toJSON(),
      runDir: this.runDir,
    };
    const cls = failureClass ?? failureClassOf(outcome);
    if (cls) summary.failureClass = cls;
    this.decorate(summary);
    writeFileSync(join(this.runDir, "report.json"), JSON.stringify(summary, null, 2), "utf8");
    this.log.emit("run_end", { ...summary });
    return summary;
  }

  /** SPEC-0013 Q24/Q28: origem da retomada e avisos no report. */
  private decorate(summary: RunSummary): void {
    if (this.resumedFrom) summary.resumedFrom = this.resumedFrom;
    if (this.warnings.length) summary.warnings = [...this.warnings];
    if (this.resources) summary.resources = { ...this.resources.report };
    const web = this.webAccess.summary();
    if (web) summary.webAccess = web;
    if (this.runSpec) summary.spec = this.runSpec;
    if (this.baseCommit) summary.baseCommit = this.baseCommit;
  }

  /**
   * SPEC-0013 Q25: snapshot com `--git-dir` separado em `<runDir>/snapshot.git`.
   * Só com ops no mesmo sistema de arquivos; falha vira evento, não aborta o run.
   */
  private takeSnapshot(): void {
    const backend = this.cfg.operations.backend;
    if (backend !== "local" && backend !== "jail") return;
    try {
      const snap = takeSnapshot(this.cfg.projectRoot, join(this.runDir, SNAPSHOT_DIR));
      this.snapshotGitDir = snap.gitDir;
      this.log.emit("snapshot", { commit: snap.commit });
      // SPEC-0015 C1: cada fase concluída grava `refs/hx/cp/<n>-<fase>` no sombra.
      const gitDir = snap.gitDir;
      this.stopCheckpoints = this.log.subscribe((rec) => {
        if (rec.kind !== "phase_done" || typeof rec.phase !== "string") return;
        try {
          const cp = checkpointSnapshot(this.cfg.projectRoot, gitDir, rec.phase);
          this.log.emit("checkpoint", { n: cp.n, phase: cp.phase, changed: cp.changed });
        } catch (e) {
          this.log.emit("checkpoint_failed", {
            phase: rec.phase,
            message: e instanceof Error ? e.message : String(e),
          });
        }
      });
    } catch (e) {
      this.log.emit("snapshot_failed", { message: e instanceof Error ? e.message : String(e) });
    }
  }

  /** SPEC-0013 Q25: sela o estado do fim do run; o revert só desfaz snapshot → selo. */
  private sealSnapshot(): void {
    this.stopCheckpoints?.();
    this.stopCheckpoints = undefined;
    if (!this.snapshotGitDir) return;
    try {
      const commit = sealSnapshot(this.cfg.projectRoot, this.snapshotGitDir);
      this.log.emit("snapshot_sealed", { commit });
    } catch (e) {
      this.log.emit("snapshot_failed", { message: e instanceof Error ? e.message : String(e) });
    }
  }
}

/** SPEC-0016 L1: HEAD do projeto (sha completo); undefined fora de repositório ou sem commit. */
function headCommit(root: string): string | undefined {
  try {
    const r = Bun.spawnSync(["git", "rev-parse", "--verify", "-q", "HEAD^{commit}"], { cwd: root });
    const sha = r.stdout.toString().trim();
    return r.exitCode === 0 && sha !== "" ? sha : undefined;
  } catch {
    return undefined;
  }
}

/** SPEC-0013 Q37: escolhe o que cabe em `limit` bytes dando prioridade ao fim da lista
 *  (o arquivo mais específico). Percorre do último ao primeiro: inteiros enquanto
 *  couberem; o primeiro que não cabe é cortado no fim (corte em bytes, sem deixar
 *  sequência UTF-8 partida); os anteriores a ele saem. `kept` mantém a ordem original
 *  (geral → específico); `omitted` = quantos do início saíram; `cut` = índice cortado. */
export function fitSpecificFirst(
  parts: string[],
  limit: number,
  sepBytes: number,
): { kept: string[]; omitted: number; cut: number | null } {
  const kept: string[] = [];
  let budget = limit;
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i]!;
    const sep = kept.length > 0 ? sepBytes : 0;
    const size = Buffer.byteLength(part);
    if (size + sep <= budget) {
      kept.unshift(part);
      budget -= size + sep;
      continue;
    }
    const room = budget - sep;
    if (room > 0) {
      const head = Buffer.from(part)
        .subarray(0, room)
        .toString("utf8")
        .replace(/\uFFFD$/, "");
      if (head.trim() !== "") {
        kept.unshift(head);
        return { kept, omitted: i, cut: i };
      }
    }
    return { kept, omitted: i + 1, cut: null };
  }
  return { kept, omitted: 0, cut: null };
}
