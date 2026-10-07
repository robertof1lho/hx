// A1 (SPEC-0011 F31 / SPEC-0013 Q08, Q44): falha de preparação do worker (jail indisponível,
// política/backend inválidos) sobe com uma classe de falha (`env`/`config`) no report.json — não
// como "sem_spec" nem como parada sem progresso.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import { HookRegistry } from "../../src/hooks/registry.ts";
import { Spend } from "../../src/kernel/budget.ts";
import { EventLog } from "../../src/kernel/events.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import { WorkerSetupError } from "../../src/workers/runner.ts";
import { createRunState, runWorkflow } from "../../src/workflows/runner.ts";
import type { Ctx, Workflow } from "../../src/workflows/types.ts";

const wf: Workflow = {
  name: "usa-worker",
  describe: "um worker",
  input: {
    type: "object",
    required: ["task"],
    properties: { task: { type: "string" } },
    additionalProperties: false,
  },
  initial: "DRAFT",
  phases: {
    DRAFT: {
      async run(ctx) {
        await ctx.worker("wiki-curator", "x");
        return { ok: true };
      },
      next: () => "DONE",
    },
  },
};

async function run(error: Error): Promise<{ thrown: unknown; report: Record<string, unknown> }> {
  const root = mkdtempSync(join(tmpdir(), "hx-wfail-"));
  const runDir = join(root, ".hx", "runs", "r1");
  mkdirSync(runDir, { recursive: true });
  const cfg = await loadConfig(root);
  const ctx: Ctx = {
    cfg,
    input: { task: "x" },
    log: new EventLog(runDir, { echo: false }),
    spend: new Spend(),
    budget: cfg.budget,
    hooks: new HookRegistry(),
    registry: new ToolRegistry(),
    runDir,
    state: createRunState("r1", "DRAFT"),
    agent: async () => ({ ok: true, output: "", iterations: 1, reason: "completed" }),
    worker: async () => {
      throw error;
    },
    gates: async () => {
      throw new Error("não esperado");
    },
    sh: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
  };
  let thrown: unknown;
  try {
    await runWorkflow(wf, ctx, { profiles: {} });
  } catch (e) {
    thrown = e;
  }
  return { thrown, report: JSON.parse(readFileSync(join(runDir, "report.json"), "utf8")) };
}

test("Q44.15 WorkerSetupError('env') vira failureClass env no report, com a mensagem original", async () => {
  const { thrown, report } = await run(
    new WorkerSetupError("env", "worker 'wiki-curator': jail indisponível (instale o ai-jail ...)"),
  );
  expect(String(thrown)).toContain("jail indisponível");
  expect(report.outcome).toBe("failed_exception");
  expect(report.failureClass).toBe("env");
});

test("Q44.15 WorkerSetupError('config') vira failureClass config", async () => {
  const { report } = await run(new WorkerSetupError("config", "política inválida"));
  expect(report.failureClass).toBe("config");
});

test("Q44.15 exceção qualquer segue como `agent`; ENOENT segue como `env` (comportamento anterior)", async () => {
  expect((await run(new Error("bug"))).report.failureClass).toBe("agent");
  const enoent = Object.assign(new Error("sem arquivo"), { code: "ENOENT" });
  expect((await run(enoent)).report.failureClass).toBe("env");
});
