// SPEC-0013 Q24: retomada por fase com handoff (hx resume <runId>).
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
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

type Call = { task: string; extra?: string; handoff?: string };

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
        ...(opts.handoff !== undefined ? { handoff: opts.handoff } : {}),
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
  expect(calls[0]?.handoff).toContain("Resuming run r1");
  expect(calls[0]?.handoff).toContain("phase IMPLEMENT");
  expect(calls[0]?.handoff).toContain("src/a.ts | 2 +-");
  expect(calls[0]?.task).toBe("implemente");
  expect(calls[1]?.handoff).toBeUndefined();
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
  const handoffs: (string | undefined)[] = [];
  base.worker = async (_name, task, opts = {}) => {
    tasks.push(task);
    handoffs.push(opts.handoff);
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
  expect(tasks).toEqual(["redija a spec", "corrija"]); // a tarefa segue intacta
  expect(handoffs[0]).toContain("Resuming run r1");
  expect(handoffs[0]).toContain("src/a.ts | 2 +-");
  expect(handoffs[1]).toBeUndefined();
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
  expect(calls[0]?.handoff).toContain("Resuming run r1");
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

test("ADR-0030: run em FAIL por halted_unreviewed é retomável e volta ao REVIEW", () => {
  const root = mkdtempSync(join(tmpdir(), "hx-resume-unrev-"));
  const state = {
    ...createRunState("r1", "IMPLEMENT"),
    phase: "FAIL",
    history: [
      { phase: "VALIDATE", ok: true, reason: "completed" },
      { phase: "REVIEW", ok: false, reason: "halted_unreviewed" },
    ],
  };
  writeFileSync(join(root, "state.json"), JSON.stringify(state));
  writeFileSync(join(root, "report.json"), JSON.stringify({ outcome: "halted_unreviewed" }));
  expect(loadResumeState(root).state.phase).toBe("REVIEW");
});

test("IDLE.2: run em FAIL por halted_idle é retomável (volta à última fase)", () => {
  const root = mkdtempSync(join(tmpdir(), "hx-resume-idle-"));
  const state = {
    ...createRunState("r1", "IMPLEMENT"),
    phase: "FAIL",
    history: [{ phase: "IMPLEMENT", ok: false, reason: "halted_idle" }],
  };
  writeFileSync(join(root, "state.json"), JSON.stringify(state));
  writeFileSync(join(root, "report.json"), JSON.stringify({ outcome: "halted_idle" }));
  expect(loadResumeState(root).state.phase).toBe("IMPLEMENT");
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
  expect(calls[0]?.handoff).toContain("Gate 'testes' failed (exit=1)");
  expect(calls[0]?.handoff).toContain("1 fail: soma");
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

// ---------- Trilha S4: origem do run (raiz real + HEAD) conferida no resume ----------

function git(root: string, ...args: string[]): string {
  const r = Bun.spawnSync(["git", "-C", root, ...args]);
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString().trim();
}

function repo(): string {
  const root = mkdtempSync(join(tmpdir(), "hx-resume-git-"));
  git(root, "init", "-q");
  git(
    root,
    "-c",
    "user.email=t@t",
    "-c",
    "user.name=t",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "base",
  );
  return root;
}

function commitEmpty(root: string, message: string): void {
  git(
    root,
    "-c",
    "user.email=t@t",
    "-c",
    "user.name=t",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    message,
  );
}

async function interruptedIn(root: string) {
  const base = await baseCtx(root, "r1", [], 3);
  const ctx: Ctx = { ...base, state: createRunState("r1", "PLAN") };
  const summary = await runWorkflow(workflow(), ctx, { profiles: {} });
  expect(summary.outcome).toBe("halted_llm_error");
  return ctx;
}

function kindsOf(runDir: string): Record<string, unknown>[] {
  return readFileSync(join(runDir, "events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

test("S4.1: state.json registra a raiz real do projeto e o HEAD no início do run", async () => {
  const root = repo();
  const ctx = await interruptedIn(root);
  const state = JSON.parse(readFileSync(join(ctx.runDir, "state.json"), "utf8"));
  expect(state.root).toBe(realpathSync(root));
  expect(state.head).toBe(git(root, "rev-parse", "HEAD"));
});

test("S4.1: state.json de outra raiz → resume recusado com mensagem", async () => {
  const root = repo();
  const ctx = await interruptedIn(root);
  const saved = loadResumeState(ctx.runDir);
  const other = repo();
  const base = await baseCtx(other, "r2", []);
  await expect(resumeWorkflow(workflow(), base, saved, { profiles: {} })).rejects.toThrow(
    /raiz.*diferente/,
  );
});

test("S4.1: HEAD avançado → recusado sem --force; aceito com --force (resume_head_mismatch)", async () => {
  const root = repo();
  const ctx = await interruptedIn(root);
  const saved = loadResumeState(ctx.runDir);
  commitEmpty(root, "fora do run");

  const refused = await baseCtx(root, "r2", []);
  await expect(resumeWorkflow(workflow(), refused, saved, { profiles: {} })).rejects.toThrow(
    /HEAD mudou.*--force/s,
  );

  const forced = await baseCtx(root, "r3", []);
  const summary = await resumeWorkflow(workflow(), forced, saved, { profiles: {}, force: true });
  expect(summary.outcome).toBe("completed");
  const mismatch = kindsOf(forced.runDir).find((e) => e.kind === "resume_head_mismatch");
  expect(mismatch?.forced).toBe(true);
  expect(mismatch?.recorded).toBe(saved.origin?.head);
  expect(mismatch?.current).toBe(git(root, "rev-parse", "HEAD"));
});

test("S4.1: commit feito pelo próprio run (commit_done) não conta como HEAD divergente", async () => {
  const root = repo();
  const base = await baseCtx(root, "r1", [], 3);
  const agent = base.agent;
  base.agent = async (profile, task, opts) => {
    if (task === "implemente") {
      commitEmpty(root, "commit do agente");
      base.log.emit("commit_done", { message: "commit do agente" });
    }
    return agent(profile, task, opts);
  };
  const ctx: Ctx = { ...base, state: createRunState("r1", "PLAN") };
  expect((await runWorkflow(workflow(), ctx, { profiles: {} })).outcome).toBe("halted_llm_error");
  const saved = loadResumeState(ctx.runDir);
  expect(saved.origin?.head).toBe(git(root, "rev-parse", "HEAD"));
  const resumed = await resumeWorkflow(workflow(), await baseCtx(root, "r2", []), saved, {
    profiles: {},
  });
  expect(resumed.outcome).toBe("completed");
});

test("S4.1: state.json antigo sem raiz/HEAD → segue com aviso (compatibilidade)", async () => {
  const root = repo();
  const ctx = await interruptedIn(root);
  const path = join(ctx.runDir, "state.json");
  const { root: _r, head: _h, ...legacy } = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, JSON.stringify(legacy));
  const saved = loadResumeState(ctx.runDir);
  const base = await baseCtx(root, "r2", []);
  const summary = await resumeWorkflow(workflow(), base, saved, { profiles: {} });
  expect(summary.outcome).toBe("completed");
  expect(summary.warnings?.join("\n")).toMatch(/sem raiz\/HEAD/);
  expect(kindsOf(base.runDir).map((e) => e.kind)).toContain("resume_unverified");
});

test("S4.2: run retomado não duplica a fase interrompida em phases; histórico anterior marcado", async () => {
  const root = repo();
  const ctx = await interruptedIn(root);
  // R8: a fase interrompida fica no histórico de origem (ok: false)
  const raw = JSON.parse(readFileSync(join(ctx.runDir, "state.json"), "utf8"));
  raw.history.push({ phase: "IMPLEMENT", ok: false, reason: "halted_user" });
  writeFileSync(join(ctx.runDir, "state.json"), JSON.stringify(raw));
  const saved = loadResumeState(ctx.runDir);
  const base = await baseCtx(root, "r2", []);
  const summary = await resumeWorkflow(workflow(), base, saved, { profiles: {} });
  expect(summary.phases).toEqual(["IMPLEMENT"]);
  expect(summary.resumedFrom).toBe("r1");
  const state = JSON.parse(readFileSync(join(base.runDir, "state.json"), "utf8"));
  expect(state.history).toEqual([
    { phase: "PLAN", ok: true, reason: "completed", resumedFrom: "r1" },
    { phase: "IMPLEMENT", ok: false, reason: "halted_user", resumedFrom: "r1" },
    { phase: "IMPLEMENT", ok: true, reason: "completed" },
  ]);
});
