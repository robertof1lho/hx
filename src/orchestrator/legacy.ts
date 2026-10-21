// Implementação anterior mantida isolada durante a migração dos clientes internos: a máquina
// IMPLEMENT → VALIDATE → (CORRECT ↺) → REVIEW → DONE escrita à mão, sem workflow declarativo.
// Só os testes a exercitam (`runLegacy` do orquestrador).
import { BudgetExceeded } from "../kernel/budget.ts";
import { LLMError } from "../kernel/llm.ts";
import type { Runner } from "../kernel/runners.ts";
import { buildOperations } from "../operations/factory.ts";
import { taskBlock } from "../prompts/run-context.ts";
import type { AgentProfile } from "../subagents/profiles.ts";
import { type ValidationReport, runGates, validationFailureFields } from "../validation/gates.ts";
import { agentOutcome, correctionInstruction } from "../workflows/implement.ts";
import { llmFailureClass } from "../workflows/types.ts";
import {
  type OrchestratorWiring,
  type RunState,
  type RunSummary,
  withRunContext,
} from "./types.ts";

export type LegacyWiring = Pick<
  OrchestratorWiring,
  | "cfg"
  | "log"
  | "runId"
  | "records"
  | "envSetup"
  | "budget"
  | "profiles"
  | "withEagerSkills"
  | "toolsOf"
  | "runnerFor"
  | "runContextFor"
  | "contextBlock"
  | "review"
  | "noteGatesEmpty"
>;

function mainProfile(w: LegacyWiring): AgentProfile {
  const p = w.profiles().main;
  if (!p) throw new Error(`perfil 'main' não encontrado em ${w.cfg.agentsDir}/main.md`);
  return p;
}

export async function runLegacy(w: LegacyWiring, task: string): Promise<RunSummary> {
  const st: RunState = {
    runId: w.runId,
    task,
    phase: "IMPLEMENT",
    correctionLoops: 0,
    escalations: 0,
    history: [],
  };
  let main = w.withEagerSkills(mainProfile(w));
  let runner: Runner = w.runnerFor(main);
  const tools = w.toolsOf(main);
  const context = w.contextBlock(undefined, undefined, undefined, main);
  let instruction = taskBlock(task);
  let handoff: string | undefined;
  let report: ValidationReport | undefined;

  w.log.emit("run_start", { runId: w.runId, task, budget: { ...w.budget() } });
  w.noteGatesEmpty("implement");

  for (;;) {
    try {
      if (st.phase === "IMPLEMENT" || st.phase === "CORRECT") {
        const runContext = w.runContextFor({
          workflow: "implement",
          phase: st.phase,
          profile: main,
          tools,
          budget: w.budget(),
          history: st.history,
          correctionLoops: st.correctionLoops,
          ...(handoff ? { handoff } : {}),
        });
        const result = await runner.run(main, tools, instruction, {
          extraContext: withRunContext(context, runContext),
        });
        st.history.push({ phase: st.phase, ok: result.ok, reason: result.reason });
        // SPEC-0013 Q01: só `completed` avança (mesma regra do workflow implement).
        const phase = agentOutcome(result);
        if (!phase.ok) {
          const outcome = phase.reason === "budget_exceeded" ? "halted_budget" : phase.reason;
          return w.records.finishLegacy(st, outcome ?? "failed", report);
        }
        st.phase = "VALIDATE";
      } else if (st.phase === "VALIDATE") {
        report = await runGates(w.cfg.gates, w.cfg.projectRoot, {
          ops: buildOperations(w.cfg.projectRoot, w.cfg.operations),
          ...(w.envSetup ? { setup: w.envSetup } : {}),
        });
        w.log.emit("validation", {
          summary: report.summary(),
          passed: report.passed,
          ...validationFailureFields(report),
        });
        if (report.passed) {
          st.phase = w.cfg.reviewEnabled ? "REVIEW" : "DONE";
        } else {
          st.phase = "CORRECT_CHECK";
          instruction = correctionInstruction(task);
          handoff = `## Why you are correcting\nThe change failed the deterministic validation.\n\n${report.feedback()}`;
        }
      } else if (st.phase === "CORRECT_CHECK") {
        if (st.correctionLoops >= w.budget().maxCorrectionLoops) {
          if (st.escalations < w.budget().maxModelEscalations) {
            st.escalations += 1;
            st.correctionLoops = 0;
            const strong = w.cfg.models.strong;
            if (strong) {
              main = { ...main, model: strong };
              runner = w.runnerFor(main);
              w.log.emit("escalate_model", { model: strong });
            }
            st.phase = "CORRECT";
          } else {
            return w.records.finishLegacy(st, "halted_max_corrections", report);
          }
        } else {
          st.correctionLoops += 1;
          w.log.emit("correction_loop", { n: st.correctionLoops });
          st.phase = "CORRECT";
        }
      } else if (st.phase === "REVIEW") {
        const verdict = await w.review(task);
        // ADR-0031: revisão sem veredito não aprova nem manda corrigir — o run para.
        if (verdict.status === "inconclusive" || verdict.status === "no_verdict") {
          return w.records.finishLegacy(st, "halted_unreviewed", report);
        }
        if (verdict.approved) {
          st.phase = "DONE";
        } else {
          instruction = correctionInstruction(task);
          handoff = `## Why you are correcting\nAn independent reviewer REJECTED the change. Their notes, verbatim:\n\n${verdict.notes}`;
          st.phase = "CORRECT_CHECK";
        }
      } else if (st.phase === "DONE") {
        return w.records.finishLegacy(st, "completed", report);
      }
    } catch (e) {
      if (e instanceof BudgetExceeded) {
        w.log.emit("budget_stop", { limit: e.limit });
        return w.records.finishLegacy(st, "halted_budget", report);
      }
      if (e instanceof LLMError) {
        w.log.emit("llm_error", { message: e.operatorMessage });
        return w.records.finishLegacy(st, "halted_llm_error", report, llmFailureClass(e.status));
      }
      throw e;
    } finally {
      w.records.checkpointLegacy(st);
    }
  }
}
