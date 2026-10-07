import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import { HookRegistry } from "../../src/hooks/registry.ts";
import { BudgetExceeded, Spend } from "../../src/kernel/budget.ts";
import { EventLog } from "../../src/kernel/events.ts";
import { LLMError } from "../../src/kernel/llm.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import { implementWorkflow } from "../../src/workflows/implement.ts";
import { createRunState, runWorkflow, validateInput } from "../../src/workflows/runner.ts";
import type { Ctx, FailureClass, Workflow } from "../../src/workflows/types.ts";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "hx-workflow-"));
  mkdirSync(join(root, ".hx", "runs", "r1"), { recursive: true });
  return loadConfig(root).then((cfg) => {
    const state = createRunState("r1", "FIRST");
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
      worker: async () => ({ ok: true, output: "", iterations: 0, reason: "completed" }),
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

// ---------- SPEC-0013 Q01 · Q02 · Q08 ----------

type AgentReply = Awaited<ReturnType<Ctx["agent"]>>;
type Verdict = { approved: boolean; notes: string; status?: string };
const PROFILES = { profiles: { main: {} as never } };

function fakeReport(passed: boolean) {
  return {
    passed,
    summary: () => (passed ? "ok" : "falhou"),
    feedback: () => "",
  } as unknown as Awaited<ReturnType<Ctx["gates"]>>;
}

async function implementCtx(opts: {
  agent?: () => Promise<AgentReply>;
  gates?: () => Promise<Awaited<ReturnType<Ctx["gates"]>>>;
  reviewEnabled?: boolean;
  reviewer?: () => Promise<Verdict>;
}) {
  const { ctx } = await fixture();
  ctx.state.phase = implementWorkflow.initial;
  const gatesSeen: number[] = [];
  const c: Ctx = {
    ...ctx,
    agent:
      opts.agent ?? (async () => ({ ok: true, output: "", iterations: 1, reason: "completed" })),
    gates:
      opts.gates ??
      (async () => {
        gatesSeen.push(1);
        return fakeReport(true);
      }),
  };
  c.state.data.reviewEnabled = opts.reviewEnabled ?? false;
  if (opts.reviewer) c.state.data.reviewer = opts.reviewer;
  return { ctx: c, gatesSeen };
}

function events(runDir: string): Record<string, unknown>[] {
  return readFileSync(join(runDir, "events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

function reportOf(runDir: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(runDir, "report.json"), "utf8"));
}

const halted = (reason: string) => async (): Promise<AgentReply> => ({
  ok: false,
  output: "",
  iterations: 3,
  reason,
});

test("Q01.1: max_iterations sem escrita encerra com halted_no_progress", async () => {
  const { ctx, gatesSeen } = await implementCtx({ agent: halted("max_iterations") });
  const s = await runWorkflow(implementWorkflow, ctx, PROFILES);
  expect(s.outcome).toBe("halted_no_progress");
  expect(s.failureClass).toBe("agent");
  expect(gatesSeen).toHaveLength(0);
});

test("Q01.2: exploration_limit nunca leva a VALIDATE (phase_done IMPLEMENT next=FAIL)", async () => {
  const { ctx, gatesSeen } = await implementCtx({ agent: halted("exploration_limit") });
  const s = await runWorkflow(implementWorkflow, ctx, PROFILES);
  expect(s.outcome).toBe("halted_no_progress");
  expect(gatesSeen).toHaveLength(0);
  const done = events(ctx.runDir).find((e) => e.kind === "phase_done" && e.phase === "IMPLEMENT");
  expect(done?.next).toBe("FAIL");
});

test("Q01.3: completed sem escrita continua chegando a VALIDATE", async () => {
  const { ctx, gatesSeen } = await implementCtx({});
  const s = await runWorkflow(implementWorkflow, ctx, PROFILES);
  expect(gatesSeen).toHaveLength(1);
  expect(s.outcome).toBe("completed");
  expect(s.failureClass).toBeUndefined();
});

test("Q01.4: interrupted vira halted_user", async () => {
  const { ctx } = await implementCtx({ agent: halted("interrupted") });
  const s = await runWorkflow(implementWorkflow, ctx, PROFILES);
  expect(s.outcome).toBe("halted_user");
  expect(s.failureClass).toBe("user");
});

test("Q01.6: implement.ts não importa childBudget", () => {
  const src = readFileSync(join(import.meta.dir, "../../src/workflows/implement.ts"), "utf8");
  expect(src).not.toContain("childBudget");
});

test("Q02.3: completed só com review.status approved/skipped ou revisão desligada", async () => {
  const cases: Array<{
    reviewEnabled: boolean;
    reviewer?: () => Promise<Verdict>;
    outcome: string;
    status: string;
  }> = [
    { reviewEnabled: false, outcome: "completed", status: "disabled" },
    { reviewEnabled: true, outcome: "completed", status: "skipped" },
    {
      reviewEnabled: true,
      reviewer: async () => ({ approved: true, notes: "", status: "approved" }),
      outcome: "completed",
      status: "approved",
    },
    {
      reviewEnabled: true,
      reviewer: async () => ({ approved: true, notes: "", status: "inconclusive" }),
      outcome: "completed_unreviewed",
      status: "inconclusive",
    },
    {
      reviewEnabled: true,
      reviewer: async () => ({ approved: true, notes: "", status: "no_verdict" }),
      outcome: "completed_unreviewed",
      status: "no_verdict",
    },
  ];
  for (const c of cases) {
    const { ctx } = await implementCtx({ reviewEnabled: c.reviewEnabled, reviewer: c.reviewer });
    const s = await runWorkflow(implementWorkflow, ctx, PROFILES);
    expect({ outcome: s.outcome, status: s.review?.status }).toEqual({
      outcome: c.outcome,
      status: c.status,
    });
    if (s.outcome === "completed") expect(["approved", "skipped", "disabled"]).toContain(c.status);
    expect(reportOf(ctx.runDir).outcome).toBe(c.outcome);
  }
});

test("Q08.1: failureClass preenchido para 503, 401, proxy inacessível, exceção de tool e budget", async () => {
  const cases: Array<{ error: Error; failureClass: FailureClass; rethrows: boolean }> = [
    { error: new LLMError("HTTP 503 do proxy", 503), failureClass: "provider", rethrows: false },
    { error: new LLMError("HTTP 401 do proxy", 401), failureClass: "config", rethrows: false },
    {
      error: new LLMError("falha de conexão com o proxy: ECONNREFUSED"),
      failureClass: "provider",
      rethrows: false,
    },
    { error: new Error("tool explodiu"), failureClass: "agent", rethrows: true },
    { error: new BudgetExceeded("max_usd", 2, 1), failureClass: "budget", rethrows: false },
  ];
  for (const c of cases) {
    const { ctx } = await implementCtx({
      agent: async () => {
        throw c.error;
      },
    });
    const run = runWorkflow(implementWorkflow, ctx, PROFILES);
    if (c.rethrows) await expect(run).rejects.toThrow("tool explodiu");
    else expect((await run).failureClass).toBe(c.failureClass);
    expect(reportOf(ctx.runDir).failureClass).toBe(c.failureClass);
  }
});

test("Q08.4: exceção de um gate gera report.json com failureClass antes de propagar", async () => {
  const { ctx } = await implementCtx({
    gates: async () => {
      throw new Error("gate quebrou");
    },
  });
  await expect(runWorkflow(implementWorkflow, ctx, PROFILES)).rejects.toThrow("gate quebrou");
  const r = reportOf(ctx.runDir);
  expect(r.outcome).toBe("failed_exception");
  expect(r.failureClass).toBe("agent");
});

test("Q08: preflight reprovado encerra antes da 1ª fase com failureClass", async () => {
  let called = 0;
  const { ctx } = await implementCtx({
    agent: async () => {
      called += 1;
      return { ok: true, output: "", iterations: 1, reason: "completed" };
    },
  });
  const s = await runWorkflow(implementWorkflow, ctx, {
    ...PROFILES,
    preflight: async () => ({ ok: false, failureClass: "config", message: "chave rejeitada" }),
  });
  expect(s.outcome).toBe("halted_llm_error");
  expect(s.failureClass).toBe("config");
  expect(called).toBe(0);
});

// ---------- SPEC-0013 Q22 ----------

test("Q22.1: o handoff do CORRECT contém o diff atual (com teto)", async () => {
  const calls: string[] = [];
  let gateRuns = 0;
  const hugeDiff = `diff --git a/src/soma.ts b/src/soma.ts\n+export const soma = 1;\n${"+x\n".repeat(20_000)}`;
  const { ctx } = await implementCtx({
    gates: async () => {
      gateRuns += 1;
      return {
        passed: gateRuns > 1,
        summary: () => "",
        feedback: () => "O portão 'testes' falhou: expected 4",
      } as unknown as Awaited<ReturnType<Ctx["gates"]>>;
    },
  });
  const c: Ctx = {
    ...ctx,
    agent: async (_p, instruction, opts = {}) => {
      calls.push(opts.handoff ?? instruction);
      return { ok: true, output: "", iterations: 1, reason: "completed" };
    },
    sh: async (cmd) => {
      if (cmd.includes("--stat"))
        return { exitCode: 0, stdout: " src/soma.ts | 2 +-\n", stderr: "" };
      if (cmd.includes("diff")) return { exitCode: 0, stdout: hugeDiff, stderr: "" };
      return { exitCode: 0, stdout: "", stderr: "" };
    },
  };
  const s = await runWorkflow(implementWorkflow, c, PROFILES);
  expect(s.outcome).toBe("completed");
  expect(calls).toHaveLength(2);
  const correct = calls[1] ?? "";
  expect(correct).toContain("expected 4");
  expect(correct).toContain("src/soma.ts | 2 +-");
  expect(correct).toContain("+export const soma = 1;");
  expect(correct).toContain("[truncated");
  expect(correct.length).toBeLessThan(20_000);
});

// ---------- SPEC-0013 Q57.1: IMPLEMENT no limite com mudanças vai aos portões ----------

/** `sh` falso: o diff fica não vazio quando o agente "escreve" (dirty = true). */
function salvageCtx(opts: { reason: string; edits: boolean; gates: boolean[] }) {
  let dirty = false;
  const agentCalls: string[] = [];
  const gatesSeen: boolean[] = [];
  return implementCtx({
    reviewEnabled: true,
    reviewer: async () => ({ approved: true, notes: "", status: "approved" }),
    agent: async () => {
      agentCalls.push(agentCalls.length === 0 ? "IMPLEMENT" : "CORRECT");
      if (agentCalls.length > 1)
        return { ok: true, output: "", iterations: 1, reason: "completed" };
      if (opts.edits) dirty = true;
      return { ok: false, output: "", iterations: 30, reason: opts.reason };
    },
    gates: async () => {
      const passed = opts.gates[gatesSeen.length] ?? true;
      gatesSeen.push(passed);
      return fakeReport(passed);
    },
  }).then(({ ctx }) => {
    ctx.sh = async () => ({ exitCode: 0, stdout: dirty ? "diff --git a/x b/x" : "", stderr: "" });
    return { ctx, agentCalls, gatesSeen };
  });
}

test("Q57.1a: limite com mudanças e portões verdes → REVIEW (implement_limit_salvaged)", async () => {
  for (const reason of ["max_iterations", "exploration_limit"]) {
    const { ctx, agentCalls, gatesSeen } = await salvageCtx({ reason, edits: true, gates: [true] });
    const s = await runWorkflow(implementWorkflow, ctx, PROFILES);
    expect(s.outcome).toBe("completed");
    expect(s.phases).toEqual(["IMPLEMENT", "VALIDATE", "REVIEW"]);
    expect(agentCalls).toEqual(["IMPLEMENT"]);
    expect(gatesSeen).toEqual([true]);
    const ev = events(ctx.runDir).find((e) => e.kind === "implement_limit_salvaged");
    expect(ev?.reason).toBe(reason);
  }
});

test("Q57.1b: limite com mudanças e portões vermelhos → CORRECT como de costume", async () => {
  const { ctx, agentCalls, gatesSeen } = await salvageCtx({
    reason: "max_iterations",
    edits: true,
    gates: [false, true],
  });
  const s = await runWorkflow(implementWorkflow, ctx, PROFILES);
  expect(s.outcome).toBe("completed");
  expect(agentCalls).toEqual(["IMPLEMENT", "CORRECT"]);
  expect(gatesSeen).toEqual([false, true]);
  expect(s.phases).toContain("CORRECT");
});

test("Q57.1c: limite sem mudanças continua halted_no_progress, sem portões", async () => {
  const { ctx, gatesSeen } = await salvageCtx({
    reason: "exploration_limit",
    edits: false,
    gates: [],
  });
  const s = await runWorkflow(implementWorkflow, ctx, PROFILES);
  expect(s.outcome).toBe("halted_no_progress");
  expect(gatesSeen).toHaveLength(0);
  expect(events(ctx.runDir).some((e) => e.kind === "implement_limit_salvaged")).toBe(false);
});

test("Q57.1d: diff indisponível (git falhou) não salva — halt como antes", async () => {
  const { ctx, gatesSeen } = await salvageCtx({ reason: "max_iterations", edits: true, gates: [] });
  ctx.sh = async () => ({ exitCode: 128, stdout: "", stderr: "not a git repository" });
  const s = await runWorkflow(implementWorkflow, ctx, PROFILES);
  expect(s.outcome).toBe("halted_no_progress");
  expect(gatesSeen).toHaveLength(0);
});

test("Q57.1e: repetition_limit com mudanças não é salvo (só limites de iteração/exploração)", async () => {
  const { ctx, gatesSeen } = await salvageCtx({
    reason: "repetition_limit",
    edits: true,
    gates: [],
  });
  const s = await runWorkflow(implementWorkflow, ctx, PROFILES);
  expect(s.outcome).toBe("halted_no_progress");
  expect(gatesSeen).toHaveLength(0);
});

test("Q57.3: VALIDATE emite stray_file_suspect uma vez por arquivo novo suspeito", async () => {
  const { ctx } = await implementCtx({
    gates: (() => {
      let n = 0;
      return async () => fakeReport(n++ > 0);
    })(),
  });
  ctx.sh = async (cmd) => ({
    exitCode: 0,
    stdout: cmd.includes("git diff") ? "" : "src/a.ts\ntest/scratch.test.ts\nout.log\n",
    stderr: "",
  });
  const s = await runWorkflow(implementWorkflow, ctx, PROFILES);
  expect(s.outcome).toBe("completed");
  expect(s.phases.filter((p) => p === "VALIDATE")).toHaveLength(2);
  const stray = events(ctx.runDir).filter((e) => e.kind === "stray_file_suspect");
  expect(stray.map((e) => e.path)).toEqual(["test/scratch.test.ts", "out.log"]);
});
