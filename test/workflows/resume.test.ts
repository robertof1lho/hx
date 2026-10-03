// SPEC-0013 Q24: retomada por fase com handoff (hx resume <runId>).
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config.ts";
import { HookRegistry } from "../../src/hooks/registry.ts";
import { Spend } from "../../src/kernel/budget.ts";
import { EventLog } from "../../src/kernel/events.ts";
import { LLMError } from "../../src/kernel/llm.ts";
import type { AgentProfile } from "../../src/subagents/profiles.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import { ValidationReport } from "../../src/validation/gates.ts";
import { implementWorkflow } from "../../src/workflows/implement.ts";
import {
  createRunState,
  loadResumeState,
  resumeWorkflow,
  runWorkflow,
  seedSpend,
} from "../../src/workflows/runner.ts";
import type { Ctx, Workflow } from "../../src/workflows/types.ts";

const schema = {
  type: "object",
  required: ["task"],
  properties: { task: { type: "string" } },
  additionalProperties: false,
};

type Call = { task: string; extra?: string };

async function baseCtx(root: string, runId: string, calls: Call[], failAt = 0) {
  const runDir = join(root, ".hx", "runs", runId);
  mkdirSync(runDir, { recursive: true });
  const cfg = await loadConfig(root);
  const spend = new Spend();
  let n = 0;
  const ctx: Omit<Ctx, "state"> = {
    cfg,
    input: { task: "x" },
    log: new EventLog(runDir),
    spend,
    budget: cfg.budget,
    hooks: new HookRegistry(),
    registry: new ToolRegistry(),
    runDir,
    agent: async (_p, task, opts = {}) => {
      n += 1;
      spend.addLlm({ costUsd: 0.01, inputTokens: 10, outputTokens: 5 });
      if (n === failAt) throw new LLMError("503 do proxy", 503);
      calls.push({
        task,
        ...(opts.extraContext !== undefined ? { extra: opts.extraContext } : {}),
      });
      return { ok: true, output: "", iterations: n, reason: "completed" };
    },
    worker: async () => ({ ok: true, output: "", iterations: 0, reason: "completed" }),
    gates: async () => {
      throw new Error("não esperado");
    },
    sh: async (cmd) =>
      cmd.includes("--stat")
        ? { exitCode: 0, stdout: " src/a.ts | 2 +-", stderr: "" }
        : { exitCode: 0, stdout: "diff --git a/src/a.ts b/src/a.ts", stderr: "" },
  };
  return ctx;
}

// PLAN (1 chamada) → IMPLEMENT (2 chamadas) → DONE
function workflow(): Workflow {
  return {
    name: "resumable",
    describe: "PLAN → IMPLEMENT",
    input: schema,
    initial: "PLAN",
    phases: {
      PLAN: {
        async run(ctx) {
          await ctx.agent("planner", "planeje");
          return { ok: true };
        },
        next: () => "IMPLEMENT",
      },
      IMPLEMENT: {
        async run(ctx) {
          await ctx.agent("main", "implemente");
          await ctx.agent("main", "termine");
          return { ok: true };
        },
        next: () => "DONE",
      },
    },
  };
}

async function interrupted() {
  const root = mkdtempSync(join(tmpdir(), "hx-resume-"));
  const base = await baseCtx(root, "r1", [], 3); // LLMError na iteração 3 (dentro de IMPLEMENT)
  const ctx: Ctx = { ...base, state: createRunState("r1", "PLAN") };
  const summary = await runWorkflow(workflow(), ctx, { profiles: {} });
  return { root, ctx, summary };
}

test("Q24.1: run interrompido em IMPLEMENT retoma em IMPLEMENT com handoff", async () => {
  const { root, ctx, summary } = await interrupted();
  expect(summary.outcome).toBe("halted_llm_error");
  const saved = loadResumeState(ctx.runDir);
  expect(saved.state.phase).toBe("IMPLEMENT");

  const calls: Call[] = [];
  const base = await baseCtx(root, "r2", calls);
  const resumed = await resumeWorkflow(workflow(), base, saved, { profiles: {} });
  expect(resumed.outcome).toBe("completed");
  // reabre no INÍCIO da fase gravada: PLAN não roda de novo; IMPLEMENT roda inteira
  expect(calls.map((c) => c.task)).toEqual(["implemente", "termine"]);
  // só a 1ª chamada recebe o handoff
  expect(calls[0]?.extra).toContain("Retomada do run r1");
  expect(calls[0]?.extra).toContain("fase IMPLEMENT");
  expect(calls[0]?.extra).toContain("src/a.ts | 2 +-");
  expect(calls[1]?.extra).toBeUndefined();
});

test("Q24.2: run concluído recusa resume", async () => {
  const root = mkdtempSync(join(tmpdir(), "hx-resume-"));
  const base = await baseCtx(root, "r1", []);
  const ctx: Ctx = { ...base, state: createRunState("r1", "PLAN") };
  const summary = await runWorkflow(workflow(), ctx, { profiles: {} });
  expect(summary.outcome).toBe("completed");
  expect(() => loadResumeState(ctx.runDir)).toThrow(/concluído/);
});

test("Q24.3: report.json retomado aponta resumedFrom e soma o spend", async () => {
  const { root, ctx } = await interrupted();
  const saved = loadResumeState(ctx.runDir);
  expect(saved.spend.llmCalls).toBe(3);
  const base = await baseCtx(root, "r2", []);
  await resumeWorkflow(workflow(), base, saved, { profiles: {} });
  const report = JSON.parse(readFileSync(join(base.runDir, "report.json"), "utf8"));
  expect(report.resumedFrom).toBe("r1");
  expect(report.spend.llmCalls).toBe(5);
  expect(report.spend.tokens).toBe(75);
  const state = JSON.parse(readFileSync(join(base.runDir, "state.json"), "utf8"));
  expect(state.runId).toBe("r2");
  expect(state.resumedFrom).toBe("r1");
});

// A1 (SPEC-0013 Q24 / Q44): na fase de um worker (curador do `spec`) o handoff também chega.
test("Q24.6: a retomada entrega o handoff ao worker na 1ª chamada, uma vez só (agent OU worker)", async () => {
  const { root, ctx } = await interrupted();
  const saved = loadResumeState(ctx.runDir);
  const tasks: string[] = [];
  const base = await baseCtx(root, "r2", []);
  base.worker = async (_name, task) => {
    tasks.push(task);
    return { ok: true, output: "", iterations: 1, reason: "completed" };
  };
  const wf: Workflow = {
    name: "com-worker",
    describe: "worker duas vezes",
    input: schema,
    initial: "DRAFT",
    phases: {
      DRAFT: {
        async run(c) {
          await c.worker("wiki-curator", "redija a spec");
          await c.worker("wiki-curator", "corrija");
          return { ok: true };
        },
        next: () => "DONE",
      },
    },
  };
  await resumeWorkflow(
    wf,
    base,
    { ...saved, state: { ...saved.state, phase: "DRAFT" } },
    {
      profiles: {},
    },
  );
  expect(tasks).toHaveLength(2);
  expect(tasks[0]).toContain("Retomada do run r1");
  expect(tasks[0]).toContain("src/a.ts | 2 +-");
  expect(tasks[0]).toContain("redija a spec"); // a tarefa original segue inteira, depois do handoff
  expect(tasks[1]).toBe("corrija");
});

test("Q24.6: o handoff consumido por um agent não se repete no worker seguinte", async () => {
  const { root, ctx } = await interrupted();
  const saved = loadResumeState(ctx.runDir);
  const tasks: string[] = [];
  const calls: Call[] = [];
  const base = await baseCtx(root, "r3", calls);
  base.worker = async (_name, task) => {
    tasks.push(task);
    return { ok: true, output: "", iterations: 1, reason: "completed" };
  };
  const wf: Workflow = {
    name: "agent-depois-worker",
    describe: "agent e worker",
    input: schema,
    initial: "A",
    phases: {
      A: {
        async run(c) {
          await c.agent("main", "primeiro");
          await c.worker("wiki-curator", "depois");
          return { ok: true };
        },
        next: () => "DONE",
      },
    },
  };
  await resumeWorkflow(
    wf,
    base,
    { ...saved, state: { ...saved.state, phase: "A" } },
    {
      profiles: {},
    },
  );
  expect(calls[0]?.extra).toContain("Retomada do run r1");
  expect(tasks).toEqual(["depois"]);
});

test("Q06.17: seedSpend na retomada preserva usd e usdSubscription (equivalente não duplica)", () => {
  const sp = new Spend();
  seedSpend(sp, { usd: 0.1, usdSubscription: 0.4, usdEquivalent: 0.5 });
  expect(sp.usd).toBeCloseTo(0.1, 9);
  expect(sp.usdSubscription).toBeCloseTo(0.4, 9);
  expect(sp.usdEquivalent).toBeCloseTo(0.5, 9);
  // state.json antigo: usdEquivalent era só a estimativa de assinatura
  const legacy = new Spend();
  seedSpend(legacy, { usd: 0.1, usdEquivalent: 0.4 });
  expect(legacy.usdSubscription).toBeCloseTo(0.4, 9);
  expect(legacy.usdEquivalent).toBeCloseTo(0.5, 9);
});

// ---------- Auditoria Q24: implementWorkflow real, desfechos retomáveis e relatório re-hidratado ----------

const mainProfile: AgentProfile = {
  name: "main",
  description: "d",
  model: null,
  tools: [],
  systemPrompt: "p",
  maxIterations: 5,
  runtime: "model",
  eagerSkills: [],
};

async function implementInterrupted(reason: string) {
  const root = mkdtempSync(join(tmpdir(), "hx-resume-impl-"));
  const base = await baseCtx(root, "r1", []);
  base.agent = async () => ({ ok: false, output: "", iterations: 1, reason });
  const ctx: Ctx = { ...base, state: createRunState("r1", implementWorkflow.initial) };
  const summary = await runWorkflow(implementWorkflow, ctx, { profiles: { main: mainProfile } });
  return { ctx, summary };
}

for (const [agentReason, outcome] of [
  ["interrupted", "halted_user"],
  ["time_limit", "time_limit"],
  ["max_iterations", "halted_no_progress"],
] as const) {
  test(`Q24 auditoria: IMPLEMENT encerrado em ${outcome} retoma na fase IMPLEMENT`, async () => {
    const { ctx, summary } = await implementInterrupted(agentReason);
    expect(summary.outcome).toBe(outcome);
    const saved = loadResumeState(ctx.runDir);
    expect(saved.state.phase).toBe("IMPLEMENT");
  });
}

test("Q24 auditoria: desfecho não retomável (halted_max_corrections) recusa com o motivo", () => {
  const root = mkdtempSync(join(tmpdir(), "hx-resume-max-"));
  const state = {
    ...createRunState("r1", "IMPLEMENT"),
    phase: "FAIL",
    history: [{ phase: "CORRECT_CHECK", ok: false, reason: "halted_max_corrections" }],
  };
  writeFileSync(join(root, "state.json"), JSON.stringify(state));
  writeFileSync(join(root, "report.json"), JSON.stringify({ outcome: "halted_max_corrections" }));
  expect(() => loadResumeState(root)).toThrow(/halted_max_corrections.*não é retomável/);
});

test("Q24 auditoria: CORRECT retomado de state.json usa o feedback do ValidationReport", async () => {
  const root = mkdtempSync(join(tmpdir(), "hx-resume-correct-"));
  const base = await baseCtx(root, "r1", []);
  const state = { ...createRunState("r1", "IMPLEMENT"), phase: "CORRECT" };
  state.data.validation = new ValidationReport([
    { name: "testes", passed: false, exitCode: 1, output: "1 fail: soma", skipped: false },
  ]);
  // o checkpoint serializa o relatório como objeto simples ({results})
  writeFileSync(join(base.runDir, "state.json"), JSON.stringify({ ...state, spend: {} }));
  const saved = loadResumeState(base.runDir);

  const calls: Call[] = [];
  const ctx2 = await baseCtx(root, "r2", calls);
  const phase = implementWorkflow.phases.CORRECT;
  if (!phase) throw new Error("fase CORRECT ausente");
  const result = await phase.run({ ...ctx2, state: saved.state });
  expect(result.ok).toBe(true);
  expect(calls[0]?.task).toContain("O portão 'testes' falhou (exit=1)");
  expect(calls[0]?.task).toContain("1 fail: soma");
});

test("Q24 auditoria: exceção em IMPLEMENT (failed_exception) retoma na fase IMPLEMENT", async () => {
  const root = mkdtempSync(join(tmpdir(), "hx-resume-exc-"));
  const base = await baseCtx(root, "r1", []);
  base.agent = async () => {
    throw new Error("hook explodiu");
  };
  const ctx: Ctx = { ...base, state: createRunState("r1", implementWorkflow.initial) };
  await expect(
    runWorkflow(implementWorkflow, ctx, { profiles: { main: mainProfile } }),
  ).rejects.toThrow("hook explodiu");
  const report = JSON.parse(readFileSync(join(ctx.runDir, "report.json"), "utf8"));
  expect(report.outcome).toBe("failed_exception");
  expect(loadResumeState(ctx.runDir).state.phase).toBe("IMPLEMENT");
});
