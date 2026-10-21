// paridade: reference/harness/orchestrator/machine.py (só a máquina determinística da Fase 1)
// A máquina de estados. É código determinístico — nenhum LLM decide o fluxo.
//   IMPLEMENT → VALIDATE → (falhou? CORRECT ↺) → REVIEW → (reprovou? CORRECT ↺) → REPORT
// O `Orchestrator` é a entrada pública (run, resume, runWorkflow, runAgentic, openSession,
// reviewDiff); as partes coesas vivem ao lado: contexto do projeto (`project-context.ts`),
// ferramentas (`tool-wiring.ts`), Ctx dos workflows (`workflow-ctx.ts`), revisão (`review.ts`),
// sessão interativa (`interactive.ts`), report/state (`run-records.ts`), snapshot
// (`run-snapshot.ts`) e o caminho legado (`legacy.ts`).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Config, globalConfigDir, remapProfileModels } from "../config/index.ts";
import type { PrText, PrWriterInput } from "../github/pr-text.ts";
import { attachDeclarativeHooks } from "../hooks/declarative.ts";
import { loadHooks } from "../hooks/loader.ts";
import { HookRegistry } from "../hooks/registry.ts";
import { type Budget, Spend, childBudgetFrom } from "../kernel/budget.ts";
import type { EventSubscriber } from "../kernel/events.ts";
import { EventLog } from "../kernel/events.ts";
import { IDLE_ABORT_REASON, watchIdle } from "../kernel/idle.ts";
import { type ImageAttachment, imageMeta } from "../kernel/images.ts";
import { LLMClient } from "../kernel/llm.ts";
import { type AgentLike, AgentLoop } from "../kernel/loop.ts";
import { DEFAULT_MAIN_MODEL, type ModelPrice, selectExecutorModel } from "../kernel/models.ts";
import { PauseGate } from "../kernel/pause-gate.ts";
import { mergeProcessInfo, pauseClock, procStartOf } from "../kernel/pause.ts";
import type { PreflightResult } from "../kernel/preflight.ts";
import { setLogPayloads } from "../kernel/redact.ts";
import { type ResourceGuard, type ResourcesReport, admitRun } from "../kernel/resources.ts";
import { ApiClaudeRunner, ClaudeAgentRunner, type Runner } from "../kernel/runners.ts";
import { LspHub } from "../lsp/client.ts";
import { McpHub } from "../mcp/client.ts";
import { attachCcSession } from "../observability/cc-session.ts";
import { attachRunIndex } from "../observability/run-index.ts";
import { deriveRunName, readNameOverride } from "../observability/run-name.ts";
import { buildOperations } from "../operations/factory.ts";
import { aiJailVersion, jailAvailable, jailVersionStatus } from "../operations/jail.ts";
import { AutoPolicy, authorizeTool } from "../permissions/auto.ts";
import type { PermissionMode } from "../permissions/mode.ts";
import {
  addModelPrice,
  configuredModels,
  effectiveContextWindows,
  effectivePrices,
} from "../pricing/resolve.ts";
import {
  type MergeInProgress,
  ONBOARD_GATES,
  type RunContext,
  type RunGate,
  SPEC_GATES,
  type TeamIsolation,
  WIKI_GATE,
  WRITE_TOOLS,
  buildRunContext,
  childPosition,
  configGates,
  describePosition,
  environmentOf,
  runBudget,
  withNetworkAccess,
} from "../prompts/run-context.ts";
import { type Skill, type SkillViewer, loadSkills, missingEagerSkills } from "../skills/loader.ts";
import { type AgentProfile, loadProfiles, profileTools } from "../subagents/profiles.ts";
import { resolveGitIdentity } from "../tools/agentic.ts";
import { type Tool, ToolRegistry } from "../tools/registry.ts";
import { WebAccessLedger } from "../tools/web.ts";
import { type ValidationReport, noGates } from "../validation/gates.ts";
import { type EnvSetup, envSetupFor } from "../validation/setup.ts";
import { loadWorkerPolicies, workersPolicyPath } from "../workers/config.ts";
import { type WorkerRunnerDeps, prepareRunStart } from "../workers/runner.ts";
import { HALTED_NEEDS_AUTHORITY, taskProtectedPaths } from "../workflows/authority.ts";
import { implementWorkflow } from "../workflows/implement.ts";
import { onboardWorkflow } from "../workflows/onboard.ts";
import { WorkflowRegistry, loadProjectWorkflows } from "../workflows/registry.ts";
import {
  assertRunId,
  checkOrigin,
  checkResumeOrigin,
  createRunState,
  exceptionClass,
  loadAgenticResume,
  loadResumeState,
  markPriorHistory,
  resumeHandoff,
  runOrigin,
  runWorkflow,
  seedSpend,
} from "../workflows/runner.ts";
import { specWorkflow } from "../workflows/spec.ts";
import type {
  Ctx,
  PhaseHistoryEntry,
  Workflow,
  RunState as WorkflowRunState,
  WorkflowSummary,
} from "../workflows/types.ts";
import { type AgenticResume, agenticResumeHandoff, runManager } from "./agentic-run.ts";
import { startExporters } from "./exporters.ts";
import { type RepoDiff, interruptedToolCall, interruptedToolNote } from "./handoff.ts";
import { ensureInitialCommit } from "./initial-commit.ts";
import { type ManagerSession, openManagerSession } from "./interactive.ts";
import { runLegacy } from "./legacy.ts";
import { readMergeInProgress } from "./merge-in-progress.ts";
import { writePrText } from "./pr-writer.ts";
import { ProjectContext } from "./project-context.ts";
import { availableModels, proxyPreflight } from "./proxy.ts";
import { reviewChange, reviewDiff } from "./review.ts";
import { modelRunName } from "./run-naming.ts";
import { RunRecords } from "./run-records.ts";
import { RunSnapshot } from "./run-snapshot.ts";
import { buildRunTools } from "./tool-wiring.ts";
import type {
  AgenticSummary,
  DesignRun,
  OrchestratorWiring,
  ReviewVerdict,
  RunContextRequest,
  RunPositionState,
  RunState,
  RunSummary,
  RunnerOptions,
} from "./types.ts";
import { type ContextBlocks, phaseHandoff } from "./types.ts";
import { workflowCtx } from "./workflow-ctx.ts";

export type { AgenticSummary, RunSummary } from "./types.ts";
export { fitSpecificFirst } from "./project-context.ts";

/**
 * `process.json` do run (src/kernel/pause.ts): pid, `starttime` (pid reciclado não é o run) e o
 * scope próprio, gravados no primeiro evento — a pasta do run nasce nele (Q09.6).
 */
function writeRunProcess(log: EventLog, resources?: ResourcesReport): void {
  try {
    const procStart = procStartOf(process.pid);
    mergeProcessInfo(log.runDir, {
      pid: process.pid,
      ...(procStart !== undefined ? { procStart } : {}),
      // Sem governo de recursos o run vive num processo que hospeda outras coisas (servidor MCP
      // em processo, sessão interativa): só pausa e parada cooperativas, nunca sinal no pid.
      ...(resources === undefined ? { cooperative: true } : {}),
      ...(resources?.cgroup && !resources.nested && resources.unit ? { unit: resources.unit } : {}),
      ...(resources?.nested ? { nested: true } : {}),
    });
  } catch (e) {
    process.stderr.write(`[run] não gravou process.json: ${String(e)}\n`);
  }
}

/** Governado: grava no primeiro evento e sai. Cooperativo: um assinante só, que também vigia. */
function recordRunProcess(
  log: EventLog,
  resources?: ResourcesReport,
  watch?: () => () => void,
): void {
  if (resources !== undefined || !watch) {
    const off = log.subscribe(() => {
      off();
      writeRunProcess(log, resources);
    });
    return;
  }
  let disarm: (() => void) | null = null;
  log.subscribe((rec) => {
    if (disarm === null) {
      writeRunProcess(log);
      disarm = watch();
    }
    const k = String(rec.kind);
    if (END_RUN_KINDS.has(k)) disarm();
  });
}

const END_RUN_KINDS = new Set([
  "run_end",
  "agentic_run_end",
  "workflow_end",
  "session_end",
  "session_close",
]);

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
  /** SPEC-0015 I1: imagens da tarefa — vão na 1ª mensagem do `main`/`manager`. */
  private images: ImageAttachment[] = [];
  /** Contexto do projeto (AGENTS.md, CONTEXT.md, wiki, design, skills) de cada agente. */
  private readonly context: ProjectContext;
  /** `report.json` e `state.json` do run (com origem da retomada, spec e HEAD). */
  private readonly records: RunRecords;
  /** SPEC-0013 Q25: repositório sombra do run (snapshot, checkpoints, selo). */
  private readonly snapshot: RunSnapshot;
  /** ADR-0038: setup das dependências do run (`[setup]`), com rede, antes dos portões. */
  private readonly envSetup?: EnvSetup;
  /** Trilha R8: interrupção externa do run (SIGINT/SIGTERM do `hx run` headless). */
  private readonly interruption = new AbortController();
  readonly hooks: HookRegistry;
  llm: AgentLike;
  /** ADR-0048: tabela de preços do LLMClient ([prices] + pricing.json dos modelos em uso). */
  private readonly priceTable: Record<string, ModelPrice>;
  /** ADR-0048: janela por modelo para o medidor (`[model_catalog]` > pricing.json). */
  readonly contextWindows: Record<string, number>;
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
  /** SPEC-0017 D3: servidores LSP do run (`[[lsp.servers]]`), sobem na primeira chamada. */
  lspHub?: LspHub;
  private readonly workerDeps: Pick<WorkerRunnerDeps, "sandboxFor" | "retryDelayMs">;
  /** Última posição de agente iniciada pelo orquestrador (pai dos filhos de delegate/team). */
  private position: RunPositionState = { workflow: "implement", phase: "IMPLEMENT", agent: "main" };
  /** KIT X7: merge parado em conflito na partida do run (lido uma vez, vai a todo `<run_context>`). */
  private merge: MergeInProgress | null = null;
  /** A run tem wiki ativa (o portão `wiki-regressao` roda). */
  private wikiOn = false;
  /** Título do modelo em voo (`[naming] model`); resolve sozinho, nunca rejeita. */
  private naming: Promise<void> = Promise.resolve();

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
    // ADR-0040: run começado por uma sessão do Claude Code grava o retrato dela no fim.
    attachCcSession(this.log, { home: globalConfigDir() });
    // SPEC-0015 H1/H2: `[[hooks]]` declarativos observam o EventLog (shell pelas operações do run).
    attachDeclarativeHooks(this.log, cfg.declarativeHooks ?? [], {
      operations: () => buildOperations(cfg.projectRoot, cfg.operations),
    });
    this.spend = new Spend();
    // `hx pause`/`hx continue`: o tempo pausado sai da parede (maxWallSeconds) e da ociosidade.
    this.spend.setPauseClock(pauseClock(this.runDir));
    // Run governado roda no próprio processo (hx run/resume/onboard): grava pid e scope para quem
    // pausa ou interrompe de fora. O servidor MCP e a TUI não: congelá-los levaria o terminal junto.
    recordRunProcess(
      this.log,
      opts.resources?.report,
      opts.resources ? undefined : () => this.armCooperativePause(),
    );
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
    this.context = new ProjectContext(cfg, this.log);
    this.snapshot = new RunSnapshot(cfg, this.runDir, this.log);
    this.envSetup = envSetupFor(cfg, (kind, fields) => this.log.emit(kind, fields));
    this.records = new RunRecords(
      this.runId,
      this.runDir,
      this.log,
      this.spend,
      this.warnings,
      this.webAccess,
      this.resources,
    );
    this.records.explorationMode = cfg.compaction.explorationNudge;
    this.hooks = opts.hooks ?? new HookRegistry();
    this.permissionMode = opts.permissionMode ?? cfg.permissions.mode;
    if (this.permissionMode === "auto") {
      this.autoPolicy = new AutoPolicy(this.log, {
        allowPrefixes: this.yolo ? [] : cfg.allowCommands,
        // no ssh/container, a raiz onde os comandos rodam é a remota
        projectRoot: cfg.operations.root || cfg.projectRoot,
        // emenda ADR-0024 (2026-10-13): o guarda do shell só onde o comando escreve nesta
        // árvore de arquivos (local e jail); no ssh/container a árvore é remota.
        // Mesma raiz que `buildOperations` dá a cada backend.
        ...(cfg.operations.backend === "local"
          ? { localRoot: cfg.projectRoot }
          : cfg.operations.backend === "jail"
            ? { localRoot: cfg.operations.root || cfg.projectRoot }
            : {}),
      });
      // Q55 (A51): fora do jail a barreira é só o piso.
      if (cfg.operations.backend !== "jail") this.warnings.push("auto_without_jail");
    }
    // Roteamento opt-in: sem [model_pools].executor vale models.main, como antes.
    const selection = selectExecutorModel(cfg);
    if (selection) this.log.emit("model_selected", { ...selection });
    // SPEC-0014 G4: `[models.profiles]` remapeia o modelo de um perfil sem copiar o arquivo.
    this.profiles = remapProfileModels(loadProfiles(cfg.agentsDirs), cfg.modelProfiles);
    // ADR-0048: preço e janela de cada modelo em uso — [prices] > pricing.json > embutido.
    const knownModels = configuredModels(cfg, [
      selection?.model ?? "",
      DEFAULT_MAIN_MODEL,
      ...Object.values(this.profiles).map((p) => p.model ?? ""),
    ]);
    this.priceTable = effectivePrices(knownModels, cfg);
    this.contextWindows = effectiveContextWindows(knownModels, cfg.modelCatalog, cfg);
    this.llm = new LLMClient({
      baseUrl: cfg.llm.baseUrl,
      apiKey: process.env[cfg.llm.apiKeyEnv] ?? "",
      authHeader: cfg.llm.authHeader,
      extraHeaders: cfg.llm.extraHeaders,
      systemInFirstMessage: cfg.llm.systemInFirstMessage,
      defaultModel: selection?.model ?? cfg.models.main ?? DEFAULT_MAIN_MODEL,
      fallbackModels: cfg.fallbackModels,
      prices: this.priceTable,
      quotaMap: cfg.quota,
      modelEffort: cfg.modelEffort,
      timeout: cfg.llm.timeoutS * 1000,
      // Q54: llm_retry, model_fallback e cost_unknown chegam ao events.jsonl (antes, sem sink,
      // nenhum desses eventos saía do cliente).
      onEvent: (type, data) => {
        this.log.emit(type, data);
        // ADR-0030 `prefer`: juiz sem independência de família vai ao report e aos avisos.
        if (type === "model_family_degraded") this.records.noteFamilyDegraded(data);
      },
      // ADR-0030: perfis com `avoid_family: implementer` nunca caem na família do implementador.
      avoidFamilyAgents: Object.values(this.profiles)
        .filter((p) => p.avoidFamily === "implementer")
        .map((p) => p.name),
      modelFamilies: cfg.modelFamilies,
      familyGuard: cfg.familyGuard,
    });
    this.skills = loadSkills(cfg.skillsDirs);
    this.registry = new ToolRegistry();
    this.workflows = new WorkflowRegistry();
    this.workflows.register(implementWorkflow);
    this.workflows.register(specWorkflow);
    this.workflows.register(onboardWorkflow);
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
    const { langfuse: langfuseExporter, memory: memoryExporter } = await startExporters(
      cfg,
      subscribers,
    );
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
    // SPEC-0017 D3: nenhum processo sobe aqui; o fim do run derruba os que subiram.
    if (cfg.lsp.servers?.length) {
      orchestrator.lspHub = new LspHub(cfg.lsp.servers, {
        log: orchestrator.log,
        root: cfg.projectRoot,
      });
      orchestrator.rebuildRegistry();
    }
    return orchestrator;
  }

  private wiringCache?: OrchestratorWiring;

  /** O orquestrador visto pelos módulos de `src/orchestrator/` (workflow, legado, sessão, revisão). */
  private get wiring(): OrchestratorWiring {
    if (this.wiringCache) return this.wiringCache;
    this.wiringCache = {
      cfg: this.cfg,
      log: this.log,
      spend: this.spend,
      runId: this.runId,
      runDir: this.runDir,
      hooks: this.hooks,
      ...(this.autoPolicy ? { autoPolicy: this.autoPolicy } : {}),
      webAccess: this.webAccess,
      workerDeps: this.workerDeps,
      context: this.context,
      records: this.records,
      contextWindows: this.contextWindows,
      ...(this.envSetup ? { envSetup: this.envSetup } : {}),
      budget: () => this.budget,
      llm: () => this.llm,
      registry: () => this.registry,
      profiles: () => this.profiles,
      skills: () => this.skills,
      mergeInProgress: () => this.merge !== null,
      skillsTools: () => this.skillsToolsList,
      lspHub: () => this.lspHub,
      images: () => this.images,
      position: () => this.position,
      withEagerSkills: (p) => this.withEagerSkills(p),
      toolsOf: (p) => this.toolsOf(p),
      runnerFor: (p, depth, opts) => this.runnerFor(p, depth, opts),
      budgetFor: (opts) => this.budgetFor(opts),
      runContextFor: (request) => this.runContextFor(request),
      contextBlock: (design, task, spec, viewer) => this.contextBlock(design, task, spec, viewer),
      review: (task, design, extra) => this.review(task, design, extra),
      noteGatesEmpty: (workflow) => this.noteGatesEmpty(workflow),
    };
    return this.wiringCache;
  }

  /**
   * Run em processo hospedeiro (sem `resources`): `hx pause` escreve o `pause.json` e o laço do
   * agente espera no `checkpoint` (kernel/pause-gate.ts); `hx runs rm --force` e `hx_interrupt`
   * pedem a parada por `interrupt.json`, vigiado enquanto o run não termina.
   */
  private armCooperativePause(): () => void {
    const gate = new PauseGate({
      runDir: this.runDir,
      log: this.log,
      onInterrupt: () => this.interrupt("hx-interrupt"),
      aborted: () => this.interruption.signal.aborted,
    });
    this.spend.setGate(gate);
    return gate.watch();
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
    return watchIdle(
      this.log,
      limitSeconds,
      (info) => {
        if (this.interruption.signal.aborted) return;
        this.log.emit("idle_limit", { ...info });
        this.interruption.abort(IDLE_ABORT_REASON);
      },
      // `hx pause`: o relógio do watchdog não anda enquanto o run está pausado.
      { now: () => Date.now() - this.spend.pausedMs() },
    );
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

  runnerFor(profile: AgentProfile, depth = 0, opts: RunnerOptions = {}): Runner {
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
      contextWindows: this.contextWindows,
      // Q55: o modo auto vale para o agente principal, o gerente, os filhos e os workers.
      ...(this.autoPolicy
        ? { permissions: opts.worker ? this.autoPolicy.withAllowlist([]) : this.autoPolicy }
        : {}),
      // SPEC-0013 Q20.3: filho de delegate/spawn_team herda o prazo do pai.
      ...(opts.deadline !== undefined ? { deadline: opts.deadline } : {}),
    });
  }

  rebuildRegistry(): void {
    const { registry, skillsTools } = buildRunTools({
      cfg: this.cfg,
      runDir: this.runDir,
      log: this.log,
      yolo: this.yolo,
      llm: this.llm,
      spend: this.spend,
      budget: this.budget,
      profiles: this.profiles,
      skills: this.skills,
      webAccess: this.webAccess,
      mcpServers: this.mcpHub?.servers ?? [],
      ...(this.lspHub ? { lspHub: this.lspHub } : {}),
      ...(this.envSetup ? { envSetup: this.envSetup } : {}),
      runnerFor: (p, depth, opts) => this.runnerFor(p, depth, opts),
      withEagerSkills: (p) => this.withEagerSkills(p),
      childRunContext: (p, tools, kind, isolation) =>
        this.childRunContext(p, tools, kind, isolation),
    });
    this.skillsToolsList = skillsTools;
    this.registry = registry;
  }

  /** Marca a run como "com wiki": baseline do lint e spec alvo. `--spec` sem wiki é erro
   *  quando o workflow fecha a spec; nos demais (ex.: `spec`) é só a spec a revisar. */
  private startWiki(state: WorkflowRunState, spec: string | undefined, closes: boolean): void {
    this.wikiOn = this.context.startWiki(state, spec, closes, this.records);
  }

  /** Contexto do projeto (sem `design`, o de uma tarefa que não é de UI), partido em estável e
   *  volátil (SPEC-0013 Q41). */
  private contextBlock(
    design?: DesignRun,
    task?: string,
    spec?: string,
    viewer?: SkillViewer,
  ): ContextBlocks {
    return this.context.block(this.skills, design, task, spec, viewer);
  }

  /** Q41: `context` é a parte estável (antes do `<run_context>`); `contextTail`, a volátil
   *  (depois dele). `workflow-ctx.ts` monta a mensagem nessa ordem. */
  private setContext(state: WorkflowRunState, blocks: ContextBlocks): void {
    state.data.context = blocks.stable;
    state.data.contextTail = blocks.volatile;
    // P2 (C2): o `<wiki>` inteiro, para os perfis que precisam do mapa (workflow-ctx).
    state.data.wikiCatalog = blocks.wikiCatalog;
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
    if (workflow === "onboard") return [...ONBOARD_GATES];
    const gates = configGates(this.cfg.gates);
    return this.wikiOn ? [...gates, WIKI_GATE] : gates;
  }

  /**
   * Monta o `<run_context>` de um agente a partir da config real do run e registra a posição
   * (pai dos filhos de delegate/spawn_team).
   */
  runContextFor(o: RunContextRequest): string {
    this.position = { workflow: o.workflow, phase: o.phase, agent: o.profile.name };
    const handoff = phaseHandoff(o.history ?? [], o.handoff);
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
      ...(this.merge ? { merge: this.merge } : {}),
      ...(o.readOnly ? { readOnly: true } : {}),
    });
  }

  /** `<run_context>` de um filho de delegate/spawn_team, posicionado na fase do pai. */
  private childRunContext(
    profile: AgentProfile,
    tools: ToolRegistry,
    kind: "delegate" | "team",
    isolation?: TeamIsolation,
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
      // P2 (C4): filho sem ferramenta que escreve (reader, researcher) não vê comandos de escrita
      // nem portões que não roda. As fases do workflow (reviewer, oracle) citam os portões e ficam.
      ...(WRITE_TOOLS.some((t) => tools.get(t)) ? {} : { readOnly: true }),
    });
    this.position = parent; // o filho não muda a posição do pai
    return text;
  }

  /** SPEC-0015 I1: metadados das imagens no evento de início (nunca os dados). */
  private imagesField(): { images?: Record<string, unknown>[] } {
    return this.images.length ? { images: this.images.map(imageMeta) } : {};
  }

  // SPEC-0011 F29: política de workers inválida falha no startup do run, antes de
  // qualquer modelo/worker. Sem arquivo de política, workers simplesmente não existem.
  private async validateWorkerPolicy(): Promise<void> {
    if (workersPolicyPath(this.cfg.projectRoot)) await loadWorkerPolicies(this.cfg.projectRoot);
  }

  /**
   * Nome do run: o derivado da tarefa sai já (`run_named`, sem LLM); com `[naming] model`, o
   * título do modelo chega em paralelo e o substitui. Falha, prazo ou fim do run antes da resposta
   * deixam o derivado — o run nunca espera por isso.
   */
  private startNaming(task: string): void {
    const derived = deriveRunName(task);
    this.records.name = derived;
    this.log.emit("run_named", { ...derived });
    const model = this.cfg.naming.model;
    if (!model) return;
    const done = new AbortController();
    const off = this.log.subscribe((rec) => {
      if (END_RUN_KINDS.has(String(rec.kind))) done.abort();
    });
    this.naming = modelRunName(task, {
      llm: this.llm,
      log: this.log,
      spend: this.spend,
      model,
      signal: AbortSignal.any([done.signal, this.interruption.signal]),
    })
      .then((r) => {
        if (done.signal.aborted) return;
        if (!r.ok) {
          this.log.emit("run_naming_fallback", { reason: r.reason, name: derived.name });
          return;
        }
        // Um nome manual dado no meio tempo vence o do modelo.
        if (readNameOverride(this.runDir)) return;
        this.records.name = { name: r.name, source: "llm" };
        this.log.emit("run_named", { name: r.name, source: "llm" });
      })
      .catch(() => {})
      .finally(off);
  }

  /** Testes: espera o título do modelo (ou o fallback) ser registrado. */
  namingSettled(): Promise<void> {
    return this.naming;
  }

  // ---------- workflows declarativos ----------
  async runWorkflow(name: string, input: Record<string, unknown>): Promise<WorkflowSummary> {
    await this.validateWorkerPolicy();
    const state = createRunState(this.runId, this.workflows.get(name).initial);
    const ops = buildOperations(this.cfg.projectRoot, this.cfg.operations);
    const design = this.context.designRun(this.workflows.get(name).ui === true);
    const taskText = typeof input.task === "string" ? input.task : undefined;
    const spec = typeof input.spec === "string" ? input.spec : undefined;
    this.startWiki(state, spec, this.workflows.get(name).closesSpec === true);
    this.setContext(state, this.contextBlock(design, taskText, spec));
    state.data.reviewEnabled = this.cfg.reviewEnabled;
    state.data.reviewer = (task: string, extra?: string) => this.review(task, design, extra);
    const ctx = this.workflowCtx(this.workflows.get(name), state, design, input, ops);
    const untrack = this.records.trackWorkers(state);
    const disarmIdle = this.armIdle(this.budget.maxIdleSeconds);
    this.noteGatesEmpty(name);
    if (taskText) this.noteTaskAuthority(this.workflows.get(name), taskText);
    if (taskText) this.startNaming(taskText);
    try {
      return await runWorkflow(this.workflows.get(name), ctx, {
        profiles: this.profiles,
        checkpoint: (current) => this.records.checkpointWorkflow(current),
        preflight: () => this.preflight(),
        ...(this.resources ? { resources: this.resources } : {}),
        signal: this.interruption.signal,
        ...(this.warnings.length ? { warnings: this.warnings } : {}),
      });
    } finally {
      disarmIdle();
      untrack();
      this.records.writeWorkersReport(state);
      this.records.writeWebAccessReport();
      this.records.writeTraceReport();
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
    return workflowCtx(this.wiring, workflow, state, design, input, ops);
  }

  /**
   * SPEC-0014 R1: sem portão habilitado o run segue, mas emite `gates_empty` e o report
   * grava o aviso. Chamado logo após o `run_start` (o diretório do run só nasce no 1º emit);
   * o workflow `spec` tem portões próprios e fica de fora.
   */
  private noteGatesEmpty(workflow: string): void {
    if (workflow === "spec" || workflow === "onboard" || !noGates(this.cfg.gates)) return;
    if (!this.warnings.includes("gates_empty")) this.warnings.push("gates_empty");
    this.log.emit("gates_empty", { workflow, allowNoGates: this.cfg.allowNoGates === true });
  }

  /**
   * Emenda ADR-0024: a tarefa cita um caminho protegido e o run não terá autoridade para mudá-lo
   * (modo auto, workflow com o `main` sem `authority`, sem gerente) — `task_needs_authority` e o
   * aviso no report, na partida. Não bloqueia o run.
   */
  private noteTaskAuthority(workflow: Workflow, task: string): void {
    if (this.permissionMode !== "auto" || !(workflow.profiles ?? []).includes("main")) return;
    if (this.profiles.main?.authority === true) return;
    const paths = taskProtectedPaths(task);
    if (paths.length === 0) return;
    this.warnings.push(`task_needs_authority: ${paths.join(", ")}`);
    this.log.emit("task_needs_authority", { workflow: workflow.name, paths });
  }

  /**
   * ADR-0038: repositório sem nenhum commit → os arquivos do hx entram no commit "hx init" antes do
   * trabalho, para o commit do run levar só o trabalho. `spec` e `onboard` não commitam: ficam de
   * fora (a fundação do onboarding entra no "hx init" do primeiro run que trabalha). Só com a raiz
   * no host (local, jail).
   */
  private ensureInitialCommit(workflow: string): void {
    if (workflow === "spec" || workflow === "onboard") return;
    if (this.cfg.operations.backend === "ssh" || this.cfg.operations.backend === "container")
      return;
    const root = this.cfg.projectRoot;
    const r = ensureInitialCommit(root, resolveGitIdentity(root, this.cfg.git));
    if (r.status === "committed") this.log.emit("hx_init_commit", { sha: r.sha, paths: r.paths });
    else if (r.status === "failed") this.log.emit("hx_init_commit_failed", { error: r.error });
  }

  async run(
    task: string,
    opts: {
      ui?: boolean;
      spec?: string;
      workflow?: string;
      images?: ImageAttachment[];
      /** SPEC-0013 Q36: fase PLAN antes do IMPLEMENT (`hx run --plan`). */
      plan?: boolean;
      /** ADR-0037: campos extras da entrada do workflow (ex.: `stage` do `onboard`). */
      input?: Record<string, unknown>;
    } = {},
  ): Promise<RunSummary> {
    await this.validateWorkerPolicy();
    this.images = opts.images ?? [];
    this.log.emit("run_start", {
      runId: this.runId,
      task,
      budget: { ...this.budget },
      ...this.imagesField(),
    });
    this.startNaming(task);
    this.noteGatesEmpty(opts.workflow ?? "implement");
    this.ensureInitialCommit(opts.workflow ?? "implement");
    this.merge = readMergeInProgress(this.cfg.projectRoot);
    if (this.eagerPreflight()) {
      const st: RunState = {
        runId: this.runId,
        task,
        phase: "IMPLEMENT",
        correctionLoops: 0,
        escalations: 0,
        history: [],
      };
      return this.records.finishLegacy(st, "halted_config", undefined, "config");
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
      | {
          task?: unknown;
          spec?: unknown;
          workflow?: unknown;
          ui?: unknown;
          plan?: unknown;
          input?: unknown;
        }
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
      ...(meta.plan === true ? { plan: true } : {}),
      ...(meta.input && typeof meta.input === "object"
        ? { input: meta.input as Record<string, unknown> }
        : {}),
    };
    await this.validateWorkerPolicy();
    this.log.emit("run_start", {
      runId: this.runId,
      task: meta.task,
      budget: { ...this.budget },
      resumedFrom: originRunId,
    });
    this.startNaming(meta.task);
    this.noteGatesEmpty(opts.workflow ?? "implement");
    this.merge = readMergeInProgress(this.cfg.projectRoot);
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
    opts: {
      ui?: boolean;
      spec?: string;
      workflow?: string;
      plan?: boolean;
      input?: Record<string, unknown>;
    },
    resume?: { from: string; handoff: string },
  ): Promise<RunSummary> {
    state.data.resume = {
      task,
      ui: opts.ui === true,
      ...(opts.spec ? { spec: opts.spec } : {}),
      ...(opts.workflow ? { workflow: opts.workflow } : {}),
      ...(opts.plan ? { plan: true } : {}),
      ...(opts.input ? { input: opts.input } : {}),
    };
    if (resume) this.records.resumedFrom = resume.from;
    // SPEC-0013 Q25: snapshot sombra antes de qualquer mutação do run.
    this.snapshot.take();
    const design = this.context.designRun(opts.ui === true);
    this.startWiki(state, opts.spec, workflow.closesSpec === true);
    this.setContext(state, this.contextBlock(design, task, opts.spec));
    state.data.reviewEnabled = this.cfg.reviewEnabled;
    state.data.reviewer = (originalTask: string, extra?: string) =>
      this.review(originalTask, design, extra);
    const ops = buildOperations(this.cfg.projectRoot, this.cfg.operations);
    const input = {
      ...opts.input,
      task,
      ...(opts.spec ? { spec: opts.spec } : {}),
      ...(opts.plan ? { plan: true } : {}),
    };
    this.noteTaskAuthority(workflow, task);
    const ctx = this.workflowCtx(workflow, state, design, input, ops);
    const untrack = this.records.trackWorkers(state);
    const disarmIdle = this.armIdle(this.budget.maxIdleSeconds);
    let result: Awaited<ReturnType<typeof runWorkflow>>;
    try {
      result = await runWorkflow(workflow, ctx, {
        profiles: this.profiles,
        checkpoint: (current) => this.records.checkpointWorkflow(current),
        preflight: () => this.preflight(),
        ...(this.resources ? { resources: this.resources } : {}),
        signal: this.interruption.signal,
        ...(resume ? { resumedFrom: resume.from, resumeHandoff: resume.handoff } : {}),
        ...(this.warnings.length ? { warnings: this.warnings } : {}),
      }).finally(() => {
        disarmIdle();
        untrack();
        this.snapshot.seal();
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
      this.records.decorate(failed);
      this.records.write(failed);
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
    const needs = state.data.needsAuthority as RunSummary["needsAuthority"] | undefined;
    if (result.outcome === HALTED_NEEDS_AUTHORITY && needs) summary.needsAuthority = needs;
    // ADR-0043: parada por falta de progresso no ledger e painéis de juízes que julgaram.
    const stalled = state.data.noProgress as RunSummary["noProgress"] | undefined;
    if (result.outcome === "halted_no_progress" && stalled) summary.noProgress = stalled;
    const panels = state.data.reviewPanels as RunSummary["reviewPanels"] | undefined;
    if (panels?.length) summary.reviewPanels = panels;
    if (design.report) summary.design = design.report;
    this.records.decorate(summary);
    this.records.write(summary);
    this.records.writeWorkersReport(state);
    this.log.emit("run_end", { ...summary });
    return summary;
  }

  // Implementação anterior mantida isolada durante a migração dos clientes internos.
  private runLegacy(task: string): Promise<RunSummary> {
    return runLegacy(this.wiring, task);
  }

  // ---------- modo orquestrador-é-o-modelo (ADR-0006) ----------
  // Sem máquina de estados: um loop só (o 'gerente'), que decide sozinho quando
  // pesquisar, delegar, validar, revisar e commitar. A única garantia que continua
  // em código é a que o `commit` tool impõe por construção. O `Budget` aqui é uma
  // rede de segurança de último recurso (`[budget_agentic]`), não governança de fluxo.
  /**
   * Emenda Q48/OOM: `hx resume <runId>` de um run `--agentic` que morreu (OOM, SIGKILL). Não há
   * fase para retomar: relança o gerente com a mesma tarefa, na mesma árvore, num run novo, com
   * o handoff (onde morreu, os commits já feitos, o diff pendente) e o spend somado. Raiz
   * diferente recusa; HEAD diferente do último checkpoint recusa sem `force` (Trilha S4).
   */
  async resumeAgentic(
    originRunId: string,
    resumeOpts: { force?: boolean } = {},
  ): Promise<AgenticSummary> {
    assertRunId(originRunId);
    const { checkpoint: ck, spend } = loadAgenticResume(join(this.cfg.runsDir, originRunId));
    const warning = checkOrigin(
      originRunId,
      { root: ck.root, head: ck.head },
      runOrigin(this.cfg.projectRoot),
      this.log,
      resumeOpts.force === true,
    );
    if (warning) this.warnings.push(warning);
    seedSpend(this.spend, spend);
    this.records.resumedFrom = originRunId;
    const ops = buildOperations(this.cfg.projectRoot, this.cfg.operations);
    const base = await agenticResumeHandoff(
      async (cmd) => {
        const r = await ops.run(cmd, this.cfg.operations.timeout);
        return { exitCode: r.exitCode, stdout: r.stdout, stderr: r.stderr };
      },
      originRunId,
      ck,
    );
    // SPEC-0015 R1 (D11): a chamada de ferramenta que ficou sem resultado no run de origem.
    const originEvents = join(this.cfg.runsDir, originRunId, "events.jsonl");
    const pending = existsSync(originEvents)
      ? interruptedToolCall(readFileSync(originEvents, "utf8"))
      : null;
    if (pending)
      this.log.emit("resume_interrupted_tool", { agent: pending.agent, tool: pending.tool });
    const handoff = pending ? `${base}\n\n${interruptedToolNote(pending)}` : base;
    return this.runAgentic(ck.task, {
      resume: { from: originRunId, handoff, baseCommit: ck.baseCommit, commits: ck.commits },
    });
  }

  async runAgentic(
    task: string,
    opts: { images?: ImageAttachment[]; resume?: AgenticResume } = {},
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
      ...(opts.resume ? { resumedFrom: opts.resume.from } : {}),
      safetyNet: { ...this.cfg.budgetAgentic },
      ...this.imagesField(),
    });
    this.startNaming(task);
    this.noteGatesEmpty("agentic");
    this.ensureInitialCommit("agentic");
    // KIT X7 também no `--agentic`: `<merge_in_progress>` e a rota de `conflitos-de-merge`.
    this.merge = readMergeInProgress(this.cfg.projectRoot);
    if (this.eagerPreflight()) return this.records.finishAgentic("halted_config", 0);
    if (this.resources && !admitRun(this.resources, (kind, f) => this.log.emit(kind, f))) {
      return this.records.finishAgentic("halted_resources", 0);
    }

    const disarmIdle = this.armIdle(this.cfg.budgetAgentic.maxIdleSeconds);
    try {
      return await runManager(this.wiring, {
        task,
        manager,
        runner,
        tools,
        signal: this.interruption.signal,
        ...(this.resources ? { resources: this.resources } : {}),
        ...(opts.resume ? { resume: opts.resume } : {}),
      });
    } finally {
      disarmIdle();
    }
  }

  // ---------- sessão interativa (SPEC-0008) ----------
  openSession(): ManagerSession {
    if (!this.profiles.manager) {
      throw new Error(`perfil 'manager' não encontrado em ${this.cfg.agentsDir}/manager.md`);
    }
    // Id distinto por sessão viva (observabilidade, débito #5): a 1ª do processo
    // usa o runId puro, as seguintes `#n`. O AgentLoop repassa o sessionId no
    // TraceContext, e o shim recebe langfuseTraceId(sessionId) — a mesma trace.
    this.sessionCount += 1;
    const sessionId = this.sessionCount === 1 ? this.runId : `${this.runId}#${this.sessionCount}`;
    return openManagerSession(this.wiring, this.profiles.manager, sessionId);
  }

  availableModels(): Promise<string[]> {
    return availableModels(this.cfg);
  }

  setDefaultModel(model: string): void {
    this.cfg.models.main = model;
    // ADR-0048: o modelo novo entra na tabela que o LLMClient consulta (mesmo objeto).
    addModelPrice(this.priceTable, model, this.cfg);
    if (this.contextWindows[model] === undefined) {
      Object.assign(this.contextWindows, effectiveContextWindows([model], {}, this.cfg));
    }
    this.llm.defaultModel = model;
    // `openSession`/`runAgentic` constroem o perfil a partir de `profiles.manager`
    // e o `AgentLoop` resolve `profile.model || this.llm.defaultModel`. Se o
    // `manager.md` fixa um `model:`, o default nunca é consultado — então
    // sobrescrevemos o pin também (clone, sem mutar o registry em lugar).
    if (this.profiles.manager) {
      this.profiles.manager = { ...this.profiles.manager, model };
    }
  }

  private review(task: string, design?: DesignRun, extra?: string): Promise<ReviewVerdict> {
    return reviewChange(this.wiring, task, design, extra, this.records.baseCommit);
  }

  /**
   * SPEC-0015 G5: revisão avulsa (`hx review`) — o perfil `reviewer` sobre um diff já
   * calculado (de `--diff a..b` ou `gh pr diff`); sem veredito devolve `approved: null`.
   */
  reviewDiff(
    task: string,
    diff: RepoDiff,
  ): Promise<{ approved: boolean | null; notes: string; status: string }> {
    return reviewDiff(this.wiring, task, diff);
  }

  /**
   * ADR-0044 (emenda 2026-10-21): título e corpo da entrega pelo `pr-writer`. Lança na falha;
   * a entrega (`writeOrFallback`) cai no texto do report.
   */
  writePr(input: PrWriterInput): Promise<PrText> {
    return writePrText(this.wiring, input);
  }

  /** SPEC-0013 Q08: preflight do proxy (pulado com LLM falso). */
  private preflight(): Promise<PreflightResult> {
    return proxyPreflight(this.cfg, this.llm, this.profiles);
  }
}
