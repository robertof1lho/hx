import type { AgentResult } from "../kernel/loop.ts";
import type { PhaseResult, Workflow } from "./types.ts";

const schema = {
  type: "object",
  required: ["task"],
  properties: { task: { type: "string" } },
  additionalProperties: false,
};

function task(ctx: Parameters<Workflow["phases"][string]["run"]>[0]): string {
  const value = ctx.input.task;
  if (typeof value !== "string") throw new Error("input.task deve ser string");
  return value;
}

/**
 * SPEC-0013 D2/Q01: só `completed` avança de IMPLEMENT/CORRECT. Parar sem concluir
 * (`max_iterations`, `exploration_limit`) é falta de progresso; `interrupted` é do
 * usuário; `budget_exceeded` segue como antes. `completed` sem escrita ("já cumpria")
 * continua indo a VALIDATE — os portões decidem.
 */
export function agentOutcome(result: AgentResult): PhaseResult {
  if (result.ok) return { ok: true, reason: result.reason, output: result.output };
  const reason =
    result.reason === "max_iterations" || result.reason === "exploration_limit"
      ? "halted_no_progress"
      : result.reason === "interrupted"
        ? "halted_user"
        : result.reason;
  return { ok: false, reason, output: result.output };
}

const UNREVIEWED = new Set(["inconclusive", "no_verdict"]);

export const implementWorkflow: Workflow = {
  name: "implement",
  describe: "Implementa uma tarefa, roda validações determinísticas e revisão independente.",
  input: schema,
  profiles: ["main"],
  initial: "IMPLEMENT",
  phases: {
    IMPLEMENT: {
      async run(ctx) {
        const instruction = (ctx.state.data.instruction as string | undefined) ?? task(ctx);
        const result = await ctx.agent("main", instruction, {
          extraContext: ctx.state.data.context as string,
        });
        return agentOutcome(result);
      },
      next(result) {
        return result.ok ? "VALIDATE" : "FAIL";
      },
    },
    VALIDATE: {
      async run(ctx) {
        const report = await ctx.gates();
        ctx.state.data.validation = report;
        ctx.log.emit("validation", { summary: report.summary(), passed: report.passed });
        return { ok: report.passed, reason: report.passed ? "passed" : "failed" };
      },
      next(result, state) {
        if (result.ok) return state.data.reviewEnabled === false ? "DONE" : "REVIEW";
        return "CORRECT_CHECK";
      },
    },
    CORRECT_CHECK: {
      async run(ctx) {
        if (ctx.state.correctionLoops >= ctx.budget.maxCorrectionLoops) {
          if (ctx.state.escalations >= ctx.budget.maxModelEscalations) {
            return { ok: false, reason: "halted_max_corrections" };
          }
          ctx.state.escalations += 1;
          ctx.state.correctionLoops = 0;
          const model = ctx.cfg.models.strong;
          if (model) ctx.log.emit("escalate_model", { model });
          ctx.state.data.model = model ?? null;
          return { ok: true, reason: "escalated" };
        }
        ctx.state.correctionLoops += 1;
        ctx.log.emit("correction_loop", { n: ctx.state.correctionLoops });
        return { ok: true, reason: "correct" };
      },
      next(result) {
        if (!result.ok) return "FAIL";
        return "CORRECT";
      },
    },
    CORRECT: {
      async run(ctx) {
        const report = ctx.state.data.validation as { feedback(): string } | undefined;
        const reviewNotes = ctx.state.data.reviewNotes as string | undefined;
        const instruction = reviewNotes
          ? `Um revisor independente reprovou a mudança:\n\n${reviewNotes}\n\nCorrija os pontos apontados.`
          : `A implementação falhou na validação determinística.\n\n${report?.feedback() ?? ""}\n\nCorrija e reexecute os portões.`;
        ctx.state.data.instruction = instruction;
        ctx.state.data.reviewNotes = undefined;
        const result = await ctx.agent("main", instruction, {
          extraContext: ctx.state.data.context as string,
          model: (ctx.state.data.model as string | null | undefined) ?? null,
        });
        return agentOutcome(result);
      },
      next(result) {
        return result.ok ? "VALIDATE" : "FAIL";
      },
    },
    REVIEW: {
      async run(ctx) {
        const reviewer = ctx.state.data.reviewer as
          | ((
              originalTask: string,
            ) => Promise<{ approved: boolean; notes: string; status?: string }>)
          | undefined;
        if (!reviewer) {
          ctx.state.data.reviewStatus = "skipped";
          return { ok: true, reason: "skipped" };
        }
        const verdict = await reviewer(task(ctx));
        const status = verdict.status ?? (verdict.approved ? "approved" : "rejected");
        ctx.state.data.reviewStatus = status;
        if (!verdict.approved) ctx.state.data.reviewNotes = verdict.notes;
        // SPEC-0013 Q02: revisão inconclusiva não barra, mas também não é aprovação.
        if (verdict.approved && UNREVIEWED.has(status)) {
          return { ok: true, reason: status, outcome: "completed_unreviewed" };
        }
        return { ok: verdict.approved, reason: verdict.approved ? "approved" : "rejected" };
      },
      next(result) {
        return result.ok ? "DONE" : "CORRECT_CHECK";
      },
    },
    DONE: {
      async run() {
        return { ok: true, reason: "completed" };
      },
      next() {
        return "DONE";
      },
    },
  },
};
