// O laço do gerente no `--agentic` (ADR-0006): um loop só, que decide sozinho quando
// pesquisar, delegar, validar, revisar e commitar. O desfecho é código: interrupção, OOM,
// erro do LLM, o livro de eventos (`AgenticLedger`: commit final, delegações e vereditos) e,
// antes de `completed`, o juiz de conclusão do próprio orquestrador (ADR-0034).
// O run grava um checkpoint mínimo (`state.json`: tarefa, raiz/branch, commits, última fronteira)
// no início e a cada commit/delegação; se o processo morrer (OOM, SIGKILL), `hx resume` relança
// o gerente na mesma árvore com um handoff (`agenticResumeHandoff`).
// decisão: ADR-0034
import { haltOutcome } from "../kernel/idle.ts";
import { LLMError, type Message } from "../kernel/llm.ts";
import type { AgentResult } from "../kernel/loop.ts";
import type { ResourceGuard } from "../kernel/resources.ts";
import type { Runner } from "../kernel/runners.ts";
import { buildOperations } from "../operations/factory.ts";
import { taskBlock } from "../prompts/run-context.ts";
import { inlineNamedSkills, stateRoutedSkillsText } from "../skills/routing.ts";
import type { AgentProfile } from "../subagents/profiles.ts";
import type { StructuredRunner } from "../subagents/structured.ts";
import type { ToolRegistry } from "../tools/registry.ts";
import {
  type AgenticBoundary,
  type AgenticCheckpoint,
  gitHead,
  runOrigin,
} from "../workflows/runner.ts";
import { llmFailureClass } from "../workflows/types.ts";
import { AgenticLedger, HALTED_INCOMPLETE } from "./agentic-outcome.ts";
import {
  type CompletionHost,
  completionFollowUp,
  completionJudgeEnabled,
  headSha,
  judgeCompletion,
  unverifiableWarning,
} from "./completion.ts";
import { type Shell, diffBlock } from "./handoff.ts";
import { type AgenticSummary, type OrchestratorWiring, withRunContext } from "./types.ts";

export type AgenticWiring = Pick<
  OrchestratorWiring,
  | "cfg"
  | "log"
  | "records"
  | "images"
  | "runContextFor"
  | "contextBlock"
  | "skills"
  | "mergeInProgress"
> &
  CompletionHost;

export interface ManagerRun {
  task: string;
  manager: AgentProfile;
  runner: Runner;
  tools: ToolRegistry;
  /** Interrupção do run (SIGINT/SIGTERM ou watchdog ocioso). */
  signal: AbortSignal;
  resources?: ResourceGuard;
  /** Retomada de um run agêntico morto: handoff na 1ª chamada e o histórico do run de origem. */
  resume?: AgenticResume;
}

export interface AgenticResume {
  from: string;
  handoff: string;
  /** HEAD do início do run de origem: base do diff do juiz e do checkpoint. */
  baseCommit: string | null;
  commits: AgenticCheckpoint["commits"];
}

/**
 * 1ª mensagem do gerente: `<task>`, o handoff da retomada e, num run que começou num merge parado,
 * a rota de estado (`conflitos-de-merge`) com o corpo da skill, porque o gerente não tem
 * `skill_open` (mesmo `inlineNamedSkills` do `main`).
 */
export function managerFirstMessage(
  w: Pick<AgenticWiring, "skills" | "mergeInProgress">,
  m: Pick<ManagerRun, "task" | "manager" | "tools" | "resume">,
): string {
  const head = m.resume ? `${taskBlock(m.task)}\n\n${m.resume.handoff}` : taskBlock(m.task);
  const routed = stateRoutedSkillsText(
    { profile: m.manager.name, phase: "RUN", mergeInProgress: w.mergeInProgress?.() === true },
    w.skills(),
  );
  if (!routed) return head;
  const inlined = m.tools.get("skill_open")
    ? ""
    : inlineNamedSkills(routed, w.skills(), m.manager.eagerSkills);
  return [head, routed, inlined].filter(Boolean).join("\n\n");
}

/** Roda o gerente até o fim e fecha o run com `finishAgentic` (report e `agentic_run_end`). */
export async function runManager(w: AgenticWiring, m: ManagerRun): Promise<AgenticSummary> {
  const { manager, runner, tools, signal } = m;
  const ledger = new AgenticLedger();
  const unwatch = w.log.subscribe((rec) => ledger.observe(rec));
  const untrack = trackAgenticCheckpoint(w, m.task, m.resume);
  let iterations = 0;
  // Mesma decisão da SPEC-0005 para o caminho headless de `run()`: um LLMError
  // (proxy fora, chave inválida) vira um `outcome` limpo com report.json escrito,
  // nunca um stack cru. O `finishAgentic` centraliza a escrita do relatório.
  try {
    const judging = completionJudgeEnabled(w);
    // ADR-0034: o juiz vê o diff desde o HEAD do início do run (commits do gerente incluídos).
    const ops = judging ? buildOperations(w.cfg.projectRoot, w.cfg.operations) : undefined;
    const base =
      m.resume?.baseCommit ??
      (ops ? await headSha((cmd) => ops.run(cmd, w.cfg.operations.timeout)) : undefined);
    const runContext = w.runContextFor({
      workflow: "agentic",
      phase: "RUN",
      profile: manager,
      tools,
      budget: w.cfg.budgetAgentic,
    });
    const extraContext = withRunContext(
      w.contextBlock(undefined, m.task, undefined, manager),
      runContext,
    );
    const images = w.images();
    const first = managerFirstMessage(w, m);
    let result: AgentResult = await runner.run(manager, tools, first, {
      extraContext,
      ...(images.length ? { images } : {}),
    });
    iterations += result.iterations;
    // Trilha S1: interrupção externa fecha como no workflow (`halted_user`); o watchdog
    // ocioso (Q51), em `halted_idle`. OOM, em `halted_resources`.
    const stopped = (): AgenticSummary | undefined => {
      if (signal.aborted) return w.records.finishAgentic(haltOutcome(signal), iterations);
      if (m.resources?.oomKilled()) {
        w.log.emit("resources_oom", { phase: "RUN", ...m.resources.report });
        return w.records.finishAgentic("halted_resources", iterations);
      }
      return undefined;
    };
    for (let round = 0; ; round++) {
      const stop = stopped();
      if (stop) return stop;
      if (!result.ok) {
        return w.records.finishAgentic(
          { outcome: result.reason, incomplete: ledger.incomplete() },
          iterations,
          result.output,
        );
      }
      // Q52: o gerente terminar bem não basta — o commit final, as delegações e os vereditos
      // dos juízes delegados decidem.
      const verdict = ledger.verdict();
      // D2: parado só por delegações que já têm um commit entregue depois delas — o juiz de
      // conclusão decide; `COMPLETE` as rebaixa a aviso, senão o desfecho segue o do livro.
      const awaiting = verdict.outcome !== "completed" && ledger.delegationsAwaitJudge();
      if ((verdict.outcome !== "completed" && !awaiting) || !judging) {
        return w.records.finishAgentic(verdict, iterations, result.output);
      }
      // ADR-0034 (R1): antes de `completed`, o juiz de conclusão no workspace final. D3: com a
      // evidência que o código produziu no run (o portão da wiki do `commit`).
      const evidence = ledger.evidence();
      const judged = await judgeCompletion(w, {
        task: m.task,
        base,
        ...(evidence ? { evidence } : {}),
      });
      const afterJudge = stopped();
      if (afterJudge) return afterJudge;
      if (judged.verdict === "COMPLETE") {
        // O `completion_judge` COMPLETE já passou pelo livro: as delegações superadas viram aviso.
        const final = ledger.verdict();
        const warnings = [
          ...(final.warnings ?? []),
          ...(judged.unverifiable ?? []).map(unverifiableWarning),
        ];
        return w.records.finishAgentic(
          { ...final, ...(warnings.length ? { warnings } : {}) },
          iterations,
          result.output,
        );
      }
      if (judged.verdict === "INCOMPLETE" && round < w.cfg.agentic.completionFollowups) {
        w.log.emit("completion_followup", { round: round + 1 });
        result = await followUp(runner, manager, tools, m.task, extraContext, judged.missing);
        iterations += result.iterations;
        continue;
      }
      const judge = {
        verdict: judged.verdict,
        ...(judged.missing ? { missing: judged.missing } : {}),
        ...(judged.reason ? { reason: judged.reason } : {}),
      };
      // D2: sem COMPLETE, a delegação que falhou continua decidindo o desfecho.
      if (awaiting) {
        return w.records.finishAgentic(
          { ...verdict, incomplete: { ...ledger.incomplete(), judge } },
          iterations,
          result.output,
        );
      }
      return w.records.finishAgentic(
        {
          outcome: HALTED_INCOMPLETE,
          failureClass: judged.failureClass ?? "agent",
          incomplete: { ...ledger.incomplete(), judge },
        },
        iterations,
        result.output,
      );
    }
  } catch (e) {
    if (signal.aborted) {
      return w.records.finishAgentic(haltOutcome(signal), iterations);
    }
    if (e instanceof LLMError) {
      // O evento é do operador (pt-BR); o `message` do LLMError é o texto em inglês do modelo.
      w.log.emit("llm_error", { message: e.operatorMessage });
      return w.records.finishAgentic(
        { outcome: "halted_llm_error", failureClass: llmFailureClass(e.status) },
        iterations,
      );
    }
    throw e;
  } finally {
    unwatch();
    untrack();
  }
}

/** Branch atual de `root`; `null` fora de git ou com HEAD destacado. */
function gitBranch(root: string): string | null {
  const r = Bun.spawnSync(["git", "-C", root, "rev-parse", "--abbrev-ref", "HEAD"], {
    stdout: "pipe",
    stderr: "ignore",
    windowsHide: true,
  });
  const name = r.exitCode === 0 ? r.stdout.toString().trim() : "";
  return name && name !== "HEAD" ? name : null;
}

/**
 * Grava o checkpoint agêntico no início e a cada fronteira (commit, início e fim de delegação),
 * a partir dos eventos do run. Falha ao gravar vira evento, nunca derruba o run.
 */
function trackAgenticCheckpoint(
  w: AgenticWiring,
  task: string,
  resume: AgenticResume | undefined,
): () => void {
  const origin = runOrigin(w.cfg.projectRoot);
  const ck: AgenticCheckpoint = {
    mode: "agentic",
    runId: w.log.runId,
    task,
    phase: "RUN",
    root: origin.root,
    branch: gitBranch(origin.root),
    baseCommit: resume ? resume.baseCommit : origin.head,
    head: origin.head,
    commits: [...(resume?.commits ?? [])],
    delegations: 0,
    boundary: { kind: "start", at: new Date().toISOString() },
  };
  const save = (boundary: Omit<AgenticBoundary, "at">): void => {
    ck.boundary = { ...boundary, at: new Date().toISOString() };
    try {
      w.records.checkpointAgentic(ck);
    } catch (e) {
      w.log.emit("checkpoint_failed", { error: String(e).slice(0, 200) });
    }
  };
  save({ kind: "start" });
  return w.log.subscribe((rec) => {
    const agent = typeof rec.agent === "string" ? { agent: rec.agent } : {};
    switch (rec.kind) {
      case "commit_done": {
        const sha = typeof rec.sha === "string" ? rec.sha : undefined;
        ck.commits.push({ ...(sha ? { sha } : {}), message: String(rec.message ?? "") });
        ck.head = sha ?? gitHead(ck.root);
        save({ kind: "commit" });
        return;
      }
      case "delegate":
      case "child_start":
        save({ kind: "delegate", ...agent });
        return;
      case "delegate_done":
      case "child_done":
        ck.delegations += 1;
        save({ kind: "delegate_done", ...agent });
        return;
    }
  });
}

function boundaryText(b: AgenticBoundary): string {
  const who = b.agent ? ` to ${b.agent}` : "";
  switch (b.kind) {
    case "start":
      return "right after it started (no commit or delegation yet)";
    case "commit":
      return "after its last commit";
    case "delegate":
      return `while a delegation${who} was in flight`;
    case "delegate_done":
      return `after a delegation${who} returned`;
  }
}

/**
 * Handoff (texto para o modelo) da retomada de um run agêntico morto: onde morreu, os commits
 * que já fez e o diff ainda não commitado.
 */
export async function agenticResumeHandoff(
  sh: Shell,
  origin: string,
  ck: AgenticCheckpoint,
): Promise<string> {
  const where = ck.branch ? `branch ${ck.branch} in ${ck.root}` : ck.root;
  const commits = ck.commits.length
    ? `Commits the previous attempt already made (oldest first):\n${ck.commits
        .map((c) => `- ${c.sha ? `${c.sha.slice(0, 12)} ` : ""}${c.message}`)
        .join("\n")}`
    : "The previous attempt made no commits.";
  const head = [
    `## Resuming run ${origin}`,
    `The previous attempt at this task (run ${origin}) died before finishing: the hx process was killed (for example out of memory), so it never closed the run. It died ${boundaryText(ck.boundary)}, at ${ck.boundary.at}, on ${where}.`,
    commits,
    "You are on the same working tree. Continue from its current state: do not redo committed work, check what is already there first.",
  ].join("\n\n");
  const diff = await diffBlock(sh);
  return diff ? `${head}\n\n${diff}` : head;
}

/**
 * Mais um turno do gerente com o `missing` do juiz: na mesma conversa quando o runner a expõe
 * (AgentLoop), senão uma nova rodada com a tarefa e o follow-up.
 */
async function followUp(
  runner: Runner,
  manager: AgentProfile,
  tools: ToolRegistry,
  task: string,
  extraContext: string,
  missing: string,
): Promise<AgentResult> {
  const r: StructuredRunner = runner;
  const text = completionFollowUp(missing);
  const prior: Message[] | undefined = r.messages;
  if (prior?.length) {
    return r.run(manager, tools, taskBlock(task), {
      continueFrom: [...prior, { role: "user", content: text }],
    });
  }
  return r.run(manager, tools, `${taskBlock(task)}\n\n${text}`, { extraContext });
}
