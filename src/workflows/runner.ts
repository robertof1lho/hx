import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { BudgetExceeded } from "../kernel/budget.ts";
import { LLMError } from "../kernel/llm.ts";
import type { AgentProfile } from "../subagents/profiles.ts";
import type { Ctx, RunState, Workflow, WorkflowSummary } from "./types.ts";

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
}

export async function runWorkflow(
  workflow: Workflow,
  ctx: Ctx,
  options: RunWorkflowOptions,
): Promise<WorkflowSummary> {
  validateInput(ctx.input, workflow.input);
  for (const name of workflow.profiles ?? []) {
    if (!options.profiles[name])
      throw new Error(`perfil '${name}' exigido pelo workflow '${workflow.name}' não encontrado`);
  }

  const checkpoint = () => {
    if (options.checkpoint) options.checkpoint(ctx.state);
    else {
      writeFileSync(
        join(ctx.runDir, "state.json"),
        JSON.stringify({ ...ctx.state, spend: ctx.spend.toJSON() }, null, 2),
        "utf8",
      );
    }
  };
  const finish = (outcome: string): WorkflowSummary => {
    const summary: WorkflowSummary = {
      runId: ctx.state.runId,
      workflow: workflow.name,
      outcome,
      phases: ctx.state.history.map((entry) => entry.phase),
      spend: ctx.spend.toJSON(),
      runDir: ctx.runDir,
      artifacts: { ...ctx.state.artifacts },
    };
    writeFileSync(join(ctx.runDir, "report.json"), JSON.stringify(summary, null, 2), "utf8");
    ctx.log.emit("workflow_end", { ...summary });
    options.onFinish?.(summary);
    return summary;
  };

  options.onStart?.();
  ctx.log.emit("workflow_start", { runId: ctx.state.runId, name: workflow.name, input: ctx.input });
  for (;;) {
    try {
      ctx.spend.check(ctx.budget);
      const phase = workflow.phases[ctx.state.phase];
      if (!phase)
        throw new Error(`fase '${ctx.state.phase}' não encontrada no workflow '${workflow.name}'`);
      const result = await phase.run(ctx);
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
        return finish("completed");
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
        ctx.log.emit("llm_error", { message: error.message });
        return finish("halted_llm_error");
      }
      throw error;
    } finally {
      checkpoint();
    }
  }
}
