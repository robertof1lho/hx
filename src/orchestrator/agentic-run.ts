// O laço do gerente no `--agentic` (ADR-0006): um loop só, que decide sozinho quando
// pesquisar, delegar, validar, revisar e commitar. O desfecho é código: interrupção, OOM,
// erro do LLM, o livro de eventos (`AgenticLedger`: commit final, delegações e vereditos) e,
// antes de `completed`, o juiz de conclusão do próprio orquestrador (ADR-0034).
// decisão: ADR-0034
import { haltOutcome } from "../kernel/idle.ts";
import { LLMError, type Message } from "../kernel/llm.ts";
import type { AgentResult } from "../kernel/loop.ts";
import type { ResourceGuard } from "../kernel/resources.ts";
import type { Runner } from "../kernel/runners.ts";
import { buildOperations } from "../operations/factory.ts";
import { taskBlock } from "../prompts/run-context.ts";
import type { AgentProfile } from "../subagents/profiles.ts";
import type { StructuredRunner } from "../subagents/structured.ts";
import type { ToolRegistry } from "../tools/registry.ts";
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
import { type AgenticSummary, type OrchestratorWiring, withRunContext } from "./types.ts";

export type AgenticWiring = Pick<
  OrchestratorWiring,
  "cfg" | "log" | "records" | "images" | "runContextFor" | "contextBlock"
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
}

/** Roda o gerente até o fim e fecha o run com `finishAgentic` (report e `agentic_run_end`). */
export async function runManager(w: AgenticWiring, m: ManagerRun): Promise<AgenticSummary> {
  const { manager, runner, tools, signal } = m;
  const ledger = new AgenticLedger();
  const unwatch = w.log.subscribe((rec) => ledger.observe(rec));
  let iterations = 0;
  // Mesma decisão da SPEC-0005 para o caminho headless de `run()`: um LLMError
  // (proxy fora, chave inválida) vira um `outcome` limpo com report.json escrito,
  // nunca um stack cru. O `finishAgentic` centraliza a escrita do relatório.
  try {
    const judging = completionJudgeEnabled(w);
    // ADR-0034: o juiz vê o diff desde o HEAD do início do run (commits do gerente incluídos).
    const ops = judging ? buildOperations(w.cfg.projectRoot, w.cfg.operations) : undefined;
    const base = ops ? await headSha((cmd) => ops.run(cmd, w.cfg.operations.timeout)) : undefined;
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
    let result: AgentResult = await runner.run(manager, tools, taskBlock(m.task), {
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
      w.log.emit("llm_error", { message: e.message });
      return w.records.finishAgentic(
        { outcome: "halted_llm_error", failureClass: llmFailureClass(e.status) },
        iterations,
      );
    }
    throw e;
  } finally {
    unwatch();
  }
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
