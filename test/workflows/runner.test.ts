import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config.ts";
import { HookRegistry } from "../../src/hooks/registry.ts";
import { BudgetExceeded, Spend } from "../../src/kernel/budget.ts";
import { EventLog } from "../../src/kernel/events.ts";
import { LLMError } from "../../src/kernel/llm.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import { createRunState, runWorkflow, validateInput } from "../../src/workflows/runner.ts";
import type { Ctx, Workflow } from "../../src/workflows/types.ts";

function fixture(initialPhase = "FIRST") {
  const root = mkdtempSync(join(tmpdir(), "hx-workflow-"));
  mkdirSync(join(root, ".hx", "runs", "r1"), { recursive: true });
  return loadConfig(root).then((cfg) => {
    const state = createRunState("r1", initialPhase);
    const ctx: Ctx = {
      cfg,
      input: { task: "x" },
      log: new EventLog(join(root, ".hx", "runs", "r1")),
      spend: new Spend(),
      budget: cfg.budget,
      hooks: new HookRegistry(),
      registry: new ToolRegistry(),
      runDir: join(root, ".hx", "runs", "r1"),
      state,
      agent: async () => ({ ok: true, output: "", iterations: 0, reason: "completed" }),
      gates: async () => {
        throw new Error("não esperado");
      },
      sh: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
    };
    return { root, ctx };
  });
}

const schema = {
  type: "object",
  required: ["task"],
  properties: { task: { type: "string" } },
  additionalProperties: false,
};

test("runner percorre fases, registra checkpoint, artefatos e relatório", async () => {
  const { ctx } = await fixture();
  const workflow: Workflow = {
    name: "two-steps",
    describe: "Teste de runner",
    input: schema,
    initial: "FIRST",
    phases: {
      FIRST: {
        async run() {
          return { ok: true, artifacts: { draft: "draft.md" } };
        },
        next() {
          return "SECOND";
        },
      },
      SECOND: {
        async run() {
          return { ok: true };
        },
        next() {
          return "DONE";
        },
      },
    },
  };
  const summary = await runWorkflow(workflow, ctx, { profiles: {} });
  expect(summary.outcome).toBe("completed");
  expect(summary.phases).toEqual(["FIRST", "SECOND"]);
  expect(summary.artifacts).toEqual({ draft: "draft.md" });
  expect(ctx.state.phase).toBe("DONE");
  expect(JSON.parse(readFileSync(join(ctx.runDir, "state.json"), "utf8"))).toMatchObject({
    phase: "DONE",
  });
  expect(JSON.parse(readFileSync(join(ctx.runDir, "report.json"), "utf8"))).toMatchObject({
    workflow: "two-steps",
  });
});

test("runner normaliza estouro de orçamento e registra o encerramento", async () => {
  const { ctx } = await fixture();
  const workflow: Workflow = {
    name: "budget-stop",
    describe: "Interrompe por orçamento",
    input: schema,
    initial: "FIRST",
    phases: {
      FIRST: {
        async run() {
          throw new BudgetExceeded("max_usd", 1, 0.5);
        },
        next() {
          return "DONE";
        },
      },
    },
  };

  const summary = await runWorkflow(workflow, ctx, { profiles: {} });

  expect(summary.outcome).toBe("halted_budget");
  expect(JSON.parse(readFileSync(join(ctx.runDir, "report.json"), "utf8"))).toMatchObject({
    workflow: "budget-stop",
    outcome: "halted_budget",
  });
  const events = readFileSync(join(ctx.runDir, "events.jsonl"), "utf8");
  expect(events).toContain('"budget_stop"');
  expect(events).toContain('"workflow_end"');
});

test("runner normaliza erro de LLM e registra o encerramento", async () => {
  const { ctx } = await fixture();
  const workflow: Workflow = {
    name: "llm-stop",
    describe: "Interrompe por LLM",
    input: schema,
    initial: "FIRST",
    phases: {
      FIRST: {
        async run() {
          throw new LLMError("falha do provedor");
        },
        next() {
          return "DONE";
        },
      },
    },
  };

  const summary = await runWorkflow(workflow, ctx, { profiles: {} });

  expect(summary.outcome).toBe("halted_llm_error");
  expect(JSON.parse(readFileSync(join(ctx.runDir, "report.json"), "utf8"))).toMatchObject({
    workflow: "llm-stop",
    outcome: "halted_llm_error",
  });
  const events = readFileSync(join(ctx.runDir, "events.jsonl"), "utf8");
  expect(events).toContain('"llm_error"');
  expect(events).toContain('"workflow_end"');
});

test("runner rejeita schema inválido antes de executar uma fase", async () => {
  const { ctx: base } = await fixture();
  const ctx: Ctx = { ...base, input: {} };
  let ran = false;
  const workflow: Workflow = {
    name: "invalid-input",
    describe: "Rejeita input inválido",
    input: schema,
    initial: "FIRST",
    phases: {
      FIRST: {
        async run() {
          ran = true;
          return { ok: true };
        },
        next() {
          return "DONE";
        },
      },
    },
  };

  await expect(runWorkflow(workflow, ctx, { profiles: {} })).rejects.toThrow(
    "input.task é obrigatório",
  );
  expect(ran).toBe(false);
});

test("runner rejeita workflow cuja fase inicial não existe", async () => {
  const { ctx } = await fixture("UNKNOWN");
  const workflow: Workflow = {
    name: "missing-phase",
    describe: "Fase inicial inválida",
    input: schema,
    initial: "UNKNOWN",
    phases: {},
  };

  await expect(runWorkflow(workflow, ctx, { profiles: {} })).rejects.toThrow(
    "fase 'UNKNOWN' não encontrada no workflow 'missing-phase'",
  );
});

test("validador de input rejeita campo obrigatório ausente e extra", () => {
  expect(() => validateInput({}, schema)).toThrow("input.task é obrigatório");
  expect(() => validateInput({ task: "x", extra: true }, schema)).toThrow(
    "input.extra não é permitido",
  );
});

test("runner falha antes de executar quando falta perfil obrigatório", async () => {
  const { ctx } = await fixture();
  const workflow: Workflow = {
    name: "needs-main",
    describe: "Teste de perfil",
    input: schema,
    profiles: ["main"],
    initial: "FIRST",
    phases: {
      FIRST: {
        async run() {
          return { ok: true };
        },
        next() {
          return "DONE";
        },
      },
    },
  };
  await expect(runWorkflow(workflow, ctx, { profiles: {} })).rejects.toThrow(
    "perfil 'main' exigido",
  );
});
