import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { BudgetExceeded, type Spend } from "../kernel/budget.ts";
import { haltOutcome } from "../kernel/idle.ts";
import { LLMError } from "../kernel/llm.ts";
import type { PreflightResult } from "../kernel/preflight.ts";
import { type ResourceGuard, admitRun } from "../kernel/resources.ts";
import { diffBlock } from "../orchestrator/handoff.ts";
import type { AgentProfile } from "../subagents/profiles.ts";
import { type GateResult, ValidationReport } from "../validation/gates.ts";
import {
  type Ctx,
  type FailureClass,
  type RunState,
  type Workflow,
  type WorkflowSummary,
  failureClassOf,
  llmFailureClass,
} from "./types.ts";

function inputError(message: string): Error {
  return new Error(`input inválido para workflow: ${message}`);
}

function validateValue(value: unknown, schema: Record<string, unknown>, path: string): void {
  const type = schema.type;
  if (type === "string" && typeof value !== "string") throw inputError(`${path} deve ser string`);
  if (type === "number" && (typeof value !== "number" || Number.isNaN(value)))
    throw inputError(`${path} deve ser number`);
  if (type === "integer" && !Number.isInteger(value)) throw inputError(`${path} deve ser integer`);
  if (type === "boolean" && typeof value !== "boolean")
    throw inputError(`${path} deve ser boolean`);
  if (type === "array") {
    if (!Array.isArray(value)) throw inputError(`${path} deve ser array`);
    if (schema.items && typeof schema.items === "object") {
      value.forEach((item, i) =>
        validateValue(item, schema.items as Record<string, unknown>, `${path}[${i}]`),
      );
    }
  }
  if (type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw inputError(`${path} deve ser object`);
    const object = value as Record<string, unknown>;
    const properties = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
    const required = (schema.required ?? []) as unknown[];
    for (const key of required) {
      if (typeof key === "string" && !(key in object))
        throw inputError(`${path}.${key} é obrigatório`);
    }
    for (const [key, child] of Object.entries(properties)) {
      if (key in object) validateValue(object[key], child, `${path}.${key}`);
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(object)) {
        if (!(key in properties)) throw inputError(`${path}.${key} não é permitido`);
      }
    }
  }
}

export function validateInput(
  input: Record<string, unknown>,
  schema: Record<string, unknown>,
): void {
  validateValue(input, schema, "input");
}

/**
 * Classe de uma exceção. Um erro que traz a própria `failureClass` válida (ex.: `WorkerSetupError`:
 * jail indisponível = `env`, política inválida = `config`) a mantém; erro de ambiente
 * (binário/arquivo ausente, permissão) → `env`; o resto → `agent`.
 */
export function exceptionClass(error: unknown): FailureClass {
  const own = (error as { failureClass?: unknown } | null)?.failureClass;
  if (own === "env" || own === "config") return own;
  const code = (error as { code?: unknown } | null)?.code;
  return code === "ENOENT" || code === "EACCES" ? "env" : "agent";
}

export function createRunState(runId: string, initial: string): RunState {
  return {
    runId,
    phase: initial,
    history: [],
    correctionLoops: 0,
    escalations: 0,
    artifacts: {},
    data: {},
    workers: {},
  };
}

export interface RunWorkflowOptions {
  profiles: Record<string, AgentProfile>;
  checkpoint?: (state: RunState) => void;
  onStart?: () => void;
  onFinish?: (summary: WorkflowSummary) => void;
  /** SPEC-0013 Q08: checagem barata do provedor antes da 1ª fase. */
  preflight?: () => Promise<PreflightResult>;
  /**
   * SPEC-0013 Q48: admissão por memória/load antes do preflight e do 1º LLM; OOM do cgroup do
   * run, visto a cada fase, encerra em `halted_resources` (classe `env`).
   */
  resources?: ResourceGuard;
  /** SPEC-0013 Q24: run de origem quando este é uma retomada (`hx resume`). */
  resumedFrom?: string;
  /** SPEC-0013 Q24: handoff injetado no `extraContext` da 1ª chamada de agente. */
  resumeHandoff?: string;
  /** SPEC-0013 Q28: avisos gravados no report (ex.: `yolo`). */
  warnings?: string[];
  /**
   * Trilha R8: interrupção externa (SIGINT/SIGTERM do `hx run` headless). Abortado, o run
   * encerra em `halted_user` na fronteira de fase, com a fase em curso retomável.
   */
  signal?: AbortSignal;
  /** Trilha S4 (só retomada): segue mesmo com HEAD diferente do gravado (`hx resume --force`). */
  force?: boolean;
}

/** SPEC-0013 Q24/Q28: o summary carrega a origem da retomada e os avisos do run. */
export interface RunWorkflowSummary extends WorkflowSummary {
  resumedFrom?: string;
  warnings?: string[];
}

/** Trilha S4: raiz real e HEAD do projeto — a origem que o resume confere. */
export interface RunOrigin {
  root: string;
  head: string | null;
}

/** HEAD (sha) do repositório em `root`; `null` fora de git ou sem commit. */
export function gitHead(root: string): string | null {
  const r = Bun.spawnSync(["git", "-C", root, "rev-parse", "-q", "--verify", "HEAD"], {
    stdout: "pipe",
    stderr: "ignore",
    windowsHide: true,
  });
  const sha = r.exitCode === 0 ? r.stdout.toString().trim() : "";
  return sha || null;
}

export function runOrigin(projectRoot: string): RunOrigin {
  const root = existsSync(projectRoot) ? realpathSync(projectRoot) : projectRoot;
  return { root, head: gitHead(root) };
}

export async function runWorkflow(
  workflow: Workflow,
  ctxIn: Ctx,
  options: RunWorkflowOptions,
): Promise<RunWorkflowSummary> {
  let ctx = ctxIn;
  validateInput(ctx.input, workflow.input);
  for (const name of workflow.profiles ?? []) {
    if (!options.profiles[name])
      // Problema de configuração do projeto (perfil ausente), não do agente.
      throw Object.assign(
        new Error(`perfil '${name}' exigido pelo workflow '${workflow.name}' não encontrado`),
        { failureClass: "config" as const },
      );
  }

  const checkpoint = () => {
    if (options.checkpoint) options.checkpoint(ctx.state);
    else {
      writeFileSync(
        join(ctx.runDir, "state.json"),
        JSON.stringify(
          {
            ...ctx.state,
            ...(options.resumedFrom ? { resumedFrom: options.resumedFrom } : {}),
            spend: ctx.spend.toJSON(),
          },
          null,
          2,
        ),
        "utf8",
      );
    }
  };
  const finish = (outcome: string, failureClass?: FailureClass): RunWorkflowSummary => {
    const cls = failureClass ?? failureClassOf(outcome);
    const data = ctx.state.data;
    const reviewStatus =
      typeof data.reviewStatus === "string"
        ? data.reviewStatus
        : data.reviewEnabled === false
          ? "disabled"
          : undefined;
    const summary: RunWorkflowSummary = {
      runId: ctx.state.runId,
      workflow: workflow.name,
      outcome,
      // Trilha S4: só as fases deste run; o histórico herdado fica marcado em state.history.
      phases: ctx.state.history.filter((entry) => !entry.resumedFrom).map((entry) => entry.phase),
      spend: ctx.spend.toJSON(),
      runDir: ctx.runDir,
      artifacts: { ...ctx.state.artifacts },
      ...(cls ? { failureClass: cls } : {}),
      ...(reviewStatus ? { review: { status: reviewStatus } } : {}),
      ...(options.resumedFrom ? { resumedFrom: options.resumedFrom } : {}),
      ...(options.warnings?.length ? { warnings: [...options.warnings] } : {}),
      ...(options.resources ? { resources: { ...options.resources.report } } : {}),
    };
    untrackHead();
    writeFileSync(join(ctx.runDir, "report.json"), JSON.stringify(summary, null, 2), "utf8");
    ctx.log.emit("workflow_end", { ...summary });
    options.onFinish?.(summary);
    return summary;
  };

  // SPEC-0013 Q24: na retomada, a 1ª chamada de agente OU de worker recebe o handoff, uma vez só,
  // em `opts.handoff` (somado ao handoff que a fase já passe). Quem monta o prompt (o
  // Orchestrator) o põe no `<handoff>` do `<run_context>`.
  let pendingHandoff = options.resumeHandoff;
  const baseAgent = ctx.agent;
  const baseWorker = ctx.worker;
  const takeHandoff = (own: string | undefined): string | undefined => {
    const resume = pendingHandoff;
    if (!resume) return own;
    pendingHandoff = undefined;
    return [resume, own].filter(Boolean).join("\n\n");
  };
  if (pendingHandoff) {
    ctx = {
      ...ctx,
      agent: (profile, task, opts = {}) => {
        const handoff = takeHandoff(opts.handoff);
        return baseAgent(profile, task, handoff ? { ...opts, handoff } : opts);
      },
      worker: (name, task, opts = {}) => {
        const handoff = takeHandoff(opts.handoff);
        return baseWorker(name, task, handoff ? { ...opts, handoff } : opts);
      },
    };
  }

  // Trilha S4: origem do run. O HEAD acompanha os commits do próprio run (`commit_done`), para
  // o resume só acusar mudança feita fora dele.
  Object.assign(ctx.state, runOrigin(ctx.cfg.projectRoot));
  const untrackHead = ctx.log.subscribe((rec) => {
    if (rec.kind === "commit_done" && ctx.state.root) ctx.state.head = gitHead(ctx.state.root);
  });

  // SPEC-0013 Q36: a entrada escolhe a fase de partida (só num run novo; o resume segue a gravada).
  if (workflow.entry && ctx.state.history.length === 0 && ctx.state.phase === workflow.initial)
    ctx.state.phase = workflow.entry(ctx.input, ctx.cfg);
  options.onStart?.();
  ctx.log.emit("workflow_start", { runId: ctx.state.runId, name: workflow.name, input: ctx.input });
  // Trilha R8: estado gravado já no início — um run morto na 1ª fase é retomável dela.
  checkpoint();
  const resources = options.resources;
  if (resources && !admitRun(resources, (kind, fields) => ctx.log.emit(kind, fields))) {
    checkpoint();
    return finish("halted_resources", "env");
  }
  // Q48.4: um filho morto pelo OOM do cgroup não é falha do agente nem exceção genérica.
  const oomHalt = (): RunWorkflowSummary | null => {
    if (!resources?.oomKilled()) return null;
    ctx.log.emit("resources_oom", { phase: ctx.state.phase, ...resources.report });
    ctx.state.history.push({ phase: ctx.state.phase, ok: false, reason: "halted_resources" });
    return finish("halted_resources", "env");
  };
  if (options.preflight) {
    const check = await options.preflight();
    if (!check.ok) {
      ctx.log.emit("preflight_failed", {
        failureClass: check.failureClass,
        message: check.message,
      });
      checkpoint();
      return finish("halted_llm_error", check.failureClass);
    }
  }
  // Trilha R8: a fase interrompida não conta como concluída (uma revisão interrompida
  // "aprovaria" por inconclusiva); `state.phase` fica nela para o resume recomeçá-la.
  // SPEC-0013 Q51: o mesmo caminho serve ao watchdog ocioso (`halted_idle`).
  const interrupted = (): RunWorkflowSummary => {
    const outcome = haltOutcome(options.signal);
    ctx.state.history.push({ phase: ctx.state.phase, ok: false, reason: outcome });
    return finish(outcome);
  };
  for (;;) {
    try {
      if (options.signal?.aborted) return interrupted();
      ctx.spend.check(ctx.budget);
      const phase = workflow.phases[ctx.state.phase];
      if (!phase)
        throw new Error(`fase '${ctx.state.phase}' não encontrada no workflow '${workflow.name}'`);
      const result = await phase.run(ctx);
      if (options.signal?.aborted) return interrupted();
      const oom = oomHalt();
      if (oom) return oom;
      ctx.state.history.push({
        phase: ctx.state.phase,
        ok: result.ok,
        reason: result.reason ?? (result.ok ? "completed" : "failed"),
      });
      Object.assign(ctx.state.artifacts, result.artifacts ?? {});
      const next = phase.next(result, ctx.state);
      ctx.log.emit("phase_done", {
        workflow: workflow.name,
        phase: ctx.state.phase,
        next,
        ok: result.ok,
      });
      if (next === "DONE") {
        ctx.state.phase = next;
        return finish(result.outcome ?? "completed");
      }
      if (next === "FAIL") {
        ctx.state.phase = next;
        return finish(
          result.reason === "budget_exceeded" ? "halted_budget" : (result.reason ?? "failed"),
        );
      }
      ctx.state.phase = next;
    } catch (error) {
      if (error instanceof BudgetExceeded) {
        ctx.log.emit("budget_stop", { limit: error.limit });
        return finish("halted_budget");
      }
      if (error instanceof LLMError) {
        ctx.log.emit("llm_error", { message: error.operatorMessage });
        return finish("halted_llm_error", llmFailureClass(error.status));
      }
      const oom = oomHalt();
      if (oom) return oom;
      // SPEC-0013 Q08.4: exceção não tratada (gate, hook, tool) deixa report.json
      // com a classe de falha antes de propagar.
      ctx.log.emit("workflow_exception", { message: String(error) });
      finish("failed_exception", exceptionClass(error));
      throw error;
    } finally {
      checkpoint();
    }
  }
}

// ---------- SPEC-0013 Q24: retomada por fase ----------

/**
 * Desfechos de run concluído: nunca retomáveis. `completed_unreviewed` não é mais produzido
 * (ADR-0031: revisão sem veredito vira `halted_unreviewed`); fica para report.json antigo.
 */
const COMPLETED = new Set(["completed", "completed_unreviewed"]);

/**
 * Auditoria Q24: desfechos que encerram o run por causa externa ao trabalho (usuário, prazo,
 * agente sem progresso, provedor, exceção, orçamento) e por isso podem recomeçar a última fase
 * não concluída. `halted_max_corrections` e afins esgotaram a política do próprio workflow:
 * retomar repetiria o mesmo laço, então ficam de fora.
 */
const RESUMABLE = new Set([
  "halted_user",
  "time_limit",
  "halted_no_progress",
  "halted_llm_error",
  "failed_exception",
  "halted_budget",
  "halted_resources",
  "halted_idle",
  // ADR-0031: revisão sem veredito — o resume refaz o REVIEW sobre a mudança que já passou nos gates.
  "halted_unreviewed",
]);

/** Estado salvo de um run interrompido: o `state.json` e o spend acumulado. */
export interface ResumeState {
  state: RunState;
  spend: Record<string, unknown>;
  /** Trilha S4: origem gravada; ausente em state.json anterior à S4. */
  origin?: RunOrigin;
}

/**
 * Auditoria Q24: o checkpoint serializa `state.data.validation` (um `ValidationReport`) como
 * objeto simples `{results}`, sem `feedback()`/`summary()`. Re-hidrata ao carregar, para o
 * CORRECT retomado e o summary do Orchestrator lerem o relatório como no run de origem.
 */
function rehydrateValidation(data: Record<string, unknown>): void {
  const value = data.validation;
  if (!value || typeof value !== "object" || value instanceof ValidationReport) return;
  const results = (value as { results?: unknown }).results;
  if (Array.isArray(results)) data.validation = new ValidationReport(results as GateResult[]);
  else data.validation = undefined;
}

/**
 * Auditoria R7: o runId de `hx resume` vira caminho sob `.ai/runs/`; só um nome simples
 * (sem `/`, sem `.`/`..`) é aceito, para nada fora de `.ai/runs/` ser lido.
 */
export function assertRunId(runId: string): void {
  if (!/^[A-Za-z0-9._-]+$/.test(runId) || runId === "." || runId === "..") {
    throw new Error(
      `runId inválido: '${runId}' (use só letras, dígitos, '.', '_' e '-'; '.' e '..' não)`,
    );
  }
}

/**
 * Run sem `state.json`: parou antes do primeiro checkpoint (o estado é gravado no fim de cada fase),
 * então não há de onde retomar. A mensagem diz isso e aponta a tarefa, tirada do `run_start`, para
 * o operador rodar de novo com `hx run`.
 */
export function noStateMessage(runDir: string): string {
  let task = "";
  try {
    for (const line of readFileSync(join(runDir, "events.jsonl"), "utf8").split("\n")) {
      if (!line.includes('"run_start"')) continue;
      const ev = JSON.parse(line) as { kind?: unknown; task?: unknown };
      if (ev.kind === "run_start" && typeof ev.task === "string") {
        task = ev.task;
        break;
      }
    }
  } catch {
    // sem events.jsonl legível: a mensagem fica sem o começo da tarefa
  }
  const first = task.trim().split("\n")[0]?.slice(0, 100) ?? "";
  const hint = first
    ? ` A tarefa começa com "${first}"; o texto completo está no evento run_start de ${join(runDir, "events.jsonl")}.`
    : "";
  return `run sem state.json: ${runDir} parou antes de gravar o primeiro checkpoint (o estado é salvo no fim de cada fase), então não há de onde retomar. Rode a mesma tarefa de novo com \`hx run\`.${hint}`;
}

/**
 * Lê `state.json` de `runDir`. Recusa run concluído (`DONE` ou report `completed*`) e run
 * encerrado em `FAIL` por desfecho não retomável. Run em `FAIL` por desfecho retomável
 * (`RESUMABLE`) volta à última fase registrada no histórico. A retomada é na fronteira de
 * fase: nada do log é reexecutado (D4).
 */
export function loadResumeState(runDir: string): ResumeState {
  const path = join(runDir, "state.json");
  if (!existsSync(path)) throw new Error(noStateMessage(runDir));
  const raw = JSON.parse(readFileSync(path, "utf8")) as RunState & {
    spend?: Record<string, unknown>;
    resumedFrom?: string;
    mode?: unknown;
  };
  if (raw.mode === "agentic") {
    throw new Error(`run ${raw.runId} é agêntico: retome com loadAgenticResume`);
  }
  const reportPath = join(runDir, "report.json");
  const reported = existsSync(reportPath)
    ? (JSON.parse(readFileSync(reportPath, "utf8")) as { outcome?: unknown }).outcome
    : undefined;
  const outcome = typeof reported === "string" ? reported : undefined;
  if (raw.phase === "DONE" || (outcome && COMPLETED.has(outcome))) {
    throw new Error(
      `run ${raw.runId} já concluído (desfecho ${outcome ?? "completed"}); resume recusado`,
    );
  }
  const { spend, resumedFrom: _origin, root, head, ...state } = raw;
  let phase = state.phase;
  if (phase === "FAIL") {
    const last = state.history?.at(-1)?.phase;
    if (!outcome || !RESUMABLE.has(outcome) || !last) {
      throw new Error(
        `run ${raw.runId} encerrado em ${outcome ?? "FAIL"}, que não é retomável; resume recusado (retomáveis: ${[...RESUMABLE].join(", ")})`,
      );
    }
    phase = last;
  }
  const data = { ...(state.data ?? {}) };
  rehydrateValidation(data);
  return {
    state: { ...state, phase, data },
    spend: spend ?? {},
    ...(typeof root === "string" ? { origin: { root, head: head ?? null } } : {}),
  };
}

// ---------- retomada do run `--agentic` (checkpoint mínimo, emenda Q48/OOM) ----------

/** Fronteira em que o checkpoint agêntico foi gravado por último. */
export interface AgenticBoundary {
  kind: "start" | "commit" | "delegate" | "delegate_done";
  agent?: string;
  at: string;
}

/**
 * `state.json` de um run `--agentic`: não há fases para retomar, só o bastante para relançar
 * o gerente na mesma árvore com um handoff (tarefa, raiz/branch, commits do run, última fronteira).
 */
export interface AgenticCheckpoint {
  mode: "agentic";
  runId: string;
  task: string;
  phase: "RUN";
  root: string;
  branch: string | null;
  /** HEAD no início do run e o atual (último commit). */
  baseCommit: string | null;
  head: string | null;
  commits: { sha?: string; message: string }[];
  delegations: number;
  boundary: AgenticBoundary;
}

export interface AgenticResumeState {
  checkpoint: AgenticCheckpoint;
  spend: Record<string, unknown>;
}

/** O `state.json` de `runDir` é de um run `--agentic`? */
export function isAgenticRunDir(runDir: string): boolean {
  try {
    const raw = JSON.parse(readFileSync(join(runDir, "state.json"), "utf8")) as { mode?: unknown };
    return raw.mode === "agentic";
  } catch {
    return false;
  }
}

/**
 * Lê o checkpoint agêntico. Recusa run concluído e desfecho não retomável (mesma regra do
 * workflow); run sem report.json (processo morto: OOM, SIGKILL) é retomável.
 */
export function loadAgenticResume(runDir: string): AgenticResumeState {
  const path = join(runDir, "state.json");
  if (!existsSync(path)) throw new Error(noStateMessage(runDir));
  const raw = JSON.parse(readFileSync(path, "utf8")) as AgenticCheckpoint & {
    spend?: Record<string, unknown>;
  };
  if (raw.mode !== "agentic" || typeof raw.task !== "string" || typeof raw.root !== "string") {
    throw new Error(`run ${raw.runId ?? runDir}: state.json não é de um run agêntico`);
  }
  const reportPath = join(runDir, "report.json");
  const reported = existsSync(reportPath)
    ? (JSON.parse(readFileSync(reportPath, "utf8")) as { outcome?: unknown }).outcome
    : undefined;
  if (typeof reported === "string" && COMPLETED.has(reported)) {
    throw new Error(`run ${raw.runId} já concluído (desfecho ${reported}); resume recusado`);
  }
  if (typeof reported === "string" && !RESUMABLE.has(reported)) {
    throw new Error(
      `run ${raw.runId} encerrado em ${reported}, que não é retomável; resume recusado (retomáveis: ${[...RESUMABLE].join(", ")})`,
    );
  }
  const { spend, ...checkpoint } = raw;
  return {
    checkpoint: {
      ...checkpoint,
      commits: Array.isArray(checkpoint.commits) ? checkpoint.commits : [],
      delegations: Number(checkpoint.delegations) || 0,
    },
    spend: spend ?? {},
  };
}

/**
 * Trilha S4: confere a origem gravada contra o projeto atual. Raiz diferente recusa sempre;
 * HEAD diferente recusa sem `force` (e emite `resume_head_mismatch` nos dois casos). Devolve o
 * aviso de compatibilidade quando o state.json não gravou a origem (run anterior à S4).
 */
export function checkResumeOrigin(
  saved: ResumeState,
  current: RunOrigin,
  log: Ctx["log"],
  force = false,
): string | undefined {
  return checkOrigin(saved.state.runId, saved.origin, current, log, force);
}

/** `checkResumeOrigin` sobre a origem crua (também a do checkpoint agêntico). */
export function checkOrigin(
  id: string,
  recorded: RunOrigin | undefined,
  current: RunOrigin,
  log: Ctx["log"],
  force = false,
): string | undefined {
  if (!recorded) {
    const warning = `run ${id}: state.json sem raiz/HEAD (anterior à verificação de origem); retomado sem conferir o repositório`;
    log.emit("resume_unverified", { resumedFrom: id });
    return warning;
  }
  if (recorded.root !== current.root) {
    throw new Error(
      `run ${id} é de outra raiz de projeto: gravada ${recorded.root}, atual ${current.root} (raiz diferente); resume recusado — rode o resume na raiz gravada`,
    );
  }
  if (recorded.head === current.head) return undefined;
  log.emit("resume_head_mismatch", {
    resumedFrom: id,
    recorded: recorded.head,
    current: current.head,
    forced: force,
  });
  if (force) return undefined;
  const short = (sha: string | null) => (sha ? sha.slice(0, 12) : "(sem commit)");
  throw new Error(
    `HEAD mudou desde o run ${id}: gravado ${short(recorded.head)}, atual ${short(current.head)}. Houve commit, checkout ou reset fora do run; a fase recomeçaria sobre um repositório diferente do que o run deixou. Confira o estado e use \`hx resume ${id} --force\` para seguir assim mesmo.`,
  );
}

/** Trilha S4: marca o histórico herdado com a origem (entrada já marcada mantém a sua). */
export function markPriorHistory(state: RunState, origin: string): RunState {
  return {
    ...state,
    history: (state.history ?? []).map((entry) =>
      entry.resumedFrom ? entry : { ...entry, resumedFrom: origin },
    ),
  };
}

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** Soma o spend do run de origem ao `Spend` do run retomado. */
export function seedSpend(spend: Spend, prior: Record<string, unknown>): void {
  spend.usd += num(prior.usd);
  // usdEquivalent é derivado (usd + usdSubscription). state.json anterior à emenda de custo
  // não tem usdSubscription e seu usdEquivalent era só a estimativa de `claude -p`.
  spend.usdSubscription += num(
    prior.usdSubscription !== undefined ? prior.usdSubscription : prior.usdEquivalent,
  );
  spend.cacheCreationInputTokens += num(prior.tokensCacheCreation);
  spend.inputTokens += num(prior.inputTokens);
  spend.outputTokens += num(prior.outputTokens);
  spend.cachedInputTokens += num(prior.tokensCached);
  spend.llmCalls += num(prior.llmCalls);
  spend.toolCalls += num(prior.toolCalls);
  spend.correctionLoops += num(prior.correctionLoops);
  spend.escalations += num(prior.escalations);
  if (prior.usdKnown === false) spend.usdKnown = false;
  const subs = prior.subscriptionCalls;
  if (subs && typeof subs === "object") {
    for (const [provider, count] of Object.entries(subs))
      spend.bumpSubscription(provider, num(count));
  }
}

/** Handoff da retomada (texto para o modelo): origem, fase e o diff atual (Q22). */
export async function resumeHandoff(sh: Ctx["sh"], origin: string, phase: string): Promise<string> {
  const diff = await diffBlock(sh);
  const head = `## Resuming run ${origin}\nThe previous run was interrupted in phase ${phase}. The phase restarts from its beginning, but the repository already holds the work shown below: continue from it instead of redoing it.`;
  return diff ? `${head}\n\n${diff}` : head;
}

/**
 * Retoma `saved` no início da fase gravada, com novo runId (o de `ctx.runDir`),
 * handoff na 1ª chamada de agente e spend somado. Resultado de tool sem registro
 * não é reexecutado: a fase recomeça do zero sobre o estado atual do repositório.
 */
export async function resumeWorkflow(
  workflow: Workflow,
  ctx: Omit<Ctx, "state">,
  saved: ResumeState,
  options: RunWorkflowOptions,
  runId = basename(ctx.runDir),
): Promise<RunWorkflowSummary> {
  const origin = saved.state.runId;
  const warning = checkResumeOrigin(saved, runOrigin(ctx.cfg.projectRoot), ctx.log, options.force);
  const state: RunState = { ...markPriorHistory(saved.state, origin), runId };
  seedSpend(ctx.spend, saved.spend);
  const handoff = await resumeHandoff(ctx.sh, origin, state.phase);
  ctx.log.emit("workflow_resume", { runId, resumedFrom: origin, phase: state.phase });
  const warnings = [...(options.warnings ?? []), ...(warning ? [warning] : [])];
  return runWorkflow(
    workflow,
    { ...ctx, state },
    {
      ...options,
      resumedFrom: origin,
      resumeHandoff: handoff,
      ...(warnings.length ? { warnings } : {}),
    },
  );
}
