// SPEC-0013 Q48: admissão e OOM do cgroup no runner de workflows (guarda injetável).
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import { HookRegistry } from "../../src/hooks/registry.ts";
import { Spend } from "../../src/kernel/budget.ts";
import { EventLog } from "../../src/kernel/events.ts";
import {
  type Admission,
  type ResourceGuard,
  admit,
  defaultResources,
  readPressure,
  resourcesReport,
} from "../../src/kernel/resources.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import { createRunState, runWorkflow } from "../../src/workflows/runner.ts";
import type { Ctx, Workflow } from "../../src/workflows/types.ts";

const CFG = defaultResources({ totalMb: 16_000, cpus: 12 });

function guard(opts: {
  admission?: Admission;
  cgroup?: boolean;
  oom?: () => boolean;
}): ResourceGuard {
  const report = resourcesReport(
    CFG,
    opts.cgroup === false
      ? { cgroup: false, reason: "sem cgroup em darwin" }
      : { cgroup: true, unit: "hx-run-1-ab.scope", path: "/x/hx-run-1-ab.scope" },
  );
  return {
    report,
    admission: () => opts.admission ?? { ok: true, availableMb: 8000, load1: 1 },
    oomKilled: opts.oom ?? (() => false),
  };
}

async function setup(phase: Workflow["phases"][string]["run"]) {
  const root = mkdtempSync(join(tmpdir(), "hx-q48-wf-"));
  const runDir = join(root, ".ai", "runs", "r1");
  mkdirSync(runDir, { recursive: true });
  const cfg = await loadConfig(root);
  let agentCalls = 0;
  const ctx: Ctx = {
    cfg,
    input: { task: "x" },
    log: new EventLog(runDir, { echo: false }),
    spend: new Spend(),
    budget: cfg.budget,
    hooks: new HookRegistry(),
    registry: new ToolRegistry(),
    runDir,
    state: createRunState("r1", "WORK"),
    agent: async () => {
      agentCalls += 1;
      return { ok: true, output: "", iterations: 1, reason: "completed" };
    },
    worker: async () => ({ ok: true, output: "", iterations: 0, reason: "completed" }),
    gates: async () => {
      throw new Error("não esperado");
    },
    sh: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
  };
  const workflow: Workflow = {
    name: "q48",
    describe: "Q48",
    input: { type: "object" },
    initial: "WORK",
    phases: {
      WORK: { run: phase, next: (r) => (r.ok ? "DONE" : "FAIL") },
    },
  };
  const events = () =>
    readFileSync(join(runDir, "events.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>);
  const report = () =>
    JSON.parse(readFileSync(join(runDir, "report.json"), "utf8")) as Record<string, unknown>;
  return { ctx, workflow, events, report, agentCalls: () => agentCalls };
}

test("Q48.1: memória abaixo do mínimo recusa o run antes de qualquer LLM, com evento e classe env", async () => {
  const s = await setup(async (ctx) => {
    await ctx.agent("main", "faça");
    return { ok: true };
  });
  let preflights = 0;
  const pressure = readPressure((name) =>
    name === "meminfo" ? "MemAvailable:   204800 kB\n" : "0.5 0.4 0.3 1/1 1\n",
  );
  const r = await runWorkflow(s.workflow, s.ctx, {
    profiles: {},
    resources: guard({ admission: admit(CFG, pressure) }),
    preflight: async () => {
      preflights += 1;
      return { ok: true };
    },
  });
  expect(r.outcome).toBe("halted_resources");
  expect(r.failureClass).toBe("env");
  expect(s.agentCalls()).toBe(0);
  expect(preflights).toBe(0);
  const refused = s.events().find((e) => e.kind === "resources_refused");
  expect(refused?.availableMb).toBe(200);
  expect(String(refused?.message)).toContain("min_available_mb");
  expect(s.report().failureClass).toBe("env");
});

test("Q48.1/Q48.3: admitido sem cgroup emite resources_admitted e resources_unbounded", async () => {
  const s = await setup(async () => ({ ok: true }));
  const r = await runWorkflow(s.workflow, s.ctx, {
    profiles: {},
    resources: guard({ cgroup: false }),
  });
  expect(r.outcome).toBe("completed");
  const kinds = s.events().map((e) => e.kind);
  expect(kinds).toContain("resources_admitted");
  expect(s.events().find((e) => e.kind === "resources_unbounded")?.reason).toBe(
    "sem cgroup em darwin",
  );
});

test("Q48.5: report.json carrega o teto efetivo e o cgroup", async () => {
  const s = await setup(async () => ({ ok: true }));
  await runWorkflow(s.workflow, s.ctx, { profiles: {}, resources: guard({}) });
  expect(s.report().resources).toEqual({
    maxMemoryMb: 6400,
    swapMaxMb: 0,
    cpuQuotaPct: 600,
    maxTasks: 4096,
    minAvailableMb: 1600,
    maxLoad: 0,
    allowParallel: false,
    cgroup: true,
    unit: "hx-run-1-ab.scope",
    reason: null,
    nested: false,
  });
  expect(s.events().some((e) => e.kind === "resources_unbounded")).toBe(false);
});

test("Q48.4: OOM do cgroup durante a fase vira halted_resources, não falha genérica", async () => {
  let oom = false;
  const s = await setup(async () => {
    oom = true; // um filho (portão, bun test) foi morto pelo OOM do cgroup
    return { ok: false, reason: "gates_failed" };
  });
  const r = await runWorkflow(s.workflow, s.ctx, {
    profiles: {},
    resources: guard({ oom: () => oom }),
  });
  expect(r.outcome).toBe("halted_resources");
  expect(r.failureClass).toBe("env");
  expect(s.events().find((e) => e.kind === "resources_oom")?.phase).toBe("WORK");
});

test("Q48.4: exceção depois do OOM também fecha em halted_resources", async () => {
  let oom = false;
  const s = await setup(async () => {
    oom = true;
    throw new Error("EPIPE: ferramenta morta");
  });
  const r = await runWorkflow(s.workflow, s.ctx, {
    profiles: {},
    resources: guard({ oom: () => oom }),
  });
  expect(r.outcome).toBe("halted_resources");
});
