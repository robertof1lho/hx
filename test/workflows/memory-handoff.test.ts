// Cobertura do requisito F27 (SPEC-0010):
// "Um workflow consegue reivindicar um handoff na 1ª fase e criar um de retorno na última."
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import { HookRegistry } from "../../src/hooks/registry.ts";
import { Spend } from "../../src/kernel/budget.ts";
import { EventLog } from "../../src/kernel/events.ts";
import { LLMError } from "../../src/kernel/llm.ts";
import type {
  MemoryClient,
  MemoryHandoff,
  MemoryObservation,
  MemorySearchHit,
} from "../../src/memory/client.ts";
import { memoryTools } from "../../src/memory/tools.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import {
  createRunState,
  loadResumeState,
  resumeWorkflow,
  runWorkflow,
} from "../../src/workflows/runner.ts";
import type { Ctx, Workflow } from "../../src/workflows/types.ts";

class FakeClient implements MemoryClient {
  readonly observations: MemoryObservation[] = [];
  readonly created: { project: string; title: string; body: string; tags?: string[] }[] = [];
  pending: MemoryHandoff | null = {
    id: "h-pending",
    title: "handoff anterior",
    body: "contexto deixado pela fase anterior",
    createdBy: "run-anterior",
  };

  async observe(observation: MemoryObservation): Promise<void> {
    this.observations.push(observation);
  }
  async search(): Promise<MemorySearchHit[]> {
    return [];
  }
  async handoffCreate(args: { project: string; title: string; body: string; tags?: string[] }) {
    this.created.push(args);
    return { id: "h-novo" };
  }
  async handoffClaim(): Promise<MemoryHandoff | null> {
    const claimed = this.pending;
    this.pending = null; // handoff é single-use, igual ao comportamento real do ai-memory
    return claimed;
  }
  async handoffList() {
    return [];
  }
  async writePage(): Promise<void> {}
  async forgetSweep() {
    return {};
  }
}

async function fixture(client: FakeClient) {
  const root = mkdtempSync(join(tmpdir(), "hx-workflow-handoff-"));
  mkdirSync(join(root, ".hx", "runs", "r1"), { recursive: true });
  const cfg = await loadConfig(root);
  const registry = new ToolRegistry(memoryTools(client, "hx"));
  const state = createRunState("r1", "FIRST");
  const ctx: Ctx = {
    cfg,
    input: { task: "x" },
    log: new EventLog(join(root, ".hx", "runs", "r1")),
    spend: new Spend(),
    budget: cfg.budget,
    hooks: new HookRegistry(),
    registry,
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
}

const schema = {
  type: "object",
  required: ["task"],
  properties: { task: { type: "string" } },
  additionalProperties: false,
};

test("F27: workflow reivindica handoff na 1ª fase e cria um de retorno na última", async () => {
  const client = new FakeClient();
  const { ctx } = await fixture(client);

  const workflow: Workflow = {
    name: "handoff-roundtrip",
    describe: "Teste de integração F27",
    input: schema,
    initial: "FIRST",
    phases: {
      FIRST: {
        async run(ctx) {
          const raw = await ctx.registry.call("memory_handoff_claim", {});
          const handoff = JSON.parse(raw) as MemoryHandoff | null;
          ctx.state.data.claimedHandoff = handoff;
          const artifacts: Record<string, string> = {};
          if (handoff) artifacts.handoffBody = handoff.body;
          return { ok: true, artifacts };
        },
        next() {
          return "LAST";
        },
      },
      LAST: {
        async run(ctx) {
          const claimed = ctx.state.data.claimedHandoff as MemoryHandoff | null;
          await ctx.registry.call("memory_handoff_create", {
            title: "retorno do workflow",
            body: `concluído a partir de: ${claimed?.title ?? "sem handoff anterior"}`,
            tags: ["f27"],
          });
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
  expect(summary.phases).toEqual(["FIRST", "LAST"]);

  // 1ª fase reivindicou o handoff pendente:
  expect(ctx.state.data.claimedHandoff).toEqual({
    id: "h-pending",
    title: "handoff anterior",
    body: "contexto deixado pela fase anterior",
    createdBy: "run-anterior",
  });
  expect(summary.artifacts.handoffBody).toBe("contexto deixado pela fase anterior");

  // handoff é single-use: uma 2ª reivindicação não encontra mais nada.
  expect(await client.handoffClaim()).toBeNull();

  // última fase criou um handoff de retorno:
  expect(client.created).toEqual([
    {
      project: "hx",
      title: "retorno do workflow",
      body: "concluído a partir de: handoff anterior",
      tags: ["f27"],
    },
  ]);
});

test("F27: workflow sem handoff pendente ainda cria o de retorno na última fase", async () => {
  const client = new FakeClient();
  client.pending = null;
  const { ctx } = await fixture(client);

  const workflow: Workflow = {
    name: "handoff-sem-anterior",
    describe: "Teste de integração F27 (sem handoff prévio)",
    input: schema,
    initial: "FIRST",
    phases: {
      FIRST: {
        async run(ctx) {
          const raw = await ctx.registry.call("memory_handoff_claim", {});
          ctx.state.data.claimedHandoff = JSON.parse(raw);
          return { ok: true };
        },
        next() {
          return "LAST";
        },
      },
      LAST: {
        async run(ctx) {
          await ctx.registry.call("memory_handoff_create", {
            title: "retorno sem handoff prévio",
            body: "primeira execução, nada para retomar",
          });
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
  expect(ctx.state.data.claimedHandoff).toBeNull();
  expect(client.created).toEqual([
    {
      project: "hx",
      title: "retorno sem handoff prévio",
      body: "primeira execução, nada para retomar",
      tags: undefined,
    },
  ]);
});

// ---------- SPEC-0013 Q24.4/Q24.5: fronteira entre o handoff de retomada e o do ai-memory ----------

function roundtrip(failLast: { value: boolean }): Workflow {
  return {
    name: "handoff-resume",
    describe: "Q24.4/Q24.5",
    input: schema,
    initial: "FIRST",
    phases: {
      FIRST: {
        async run(ctx) {
          const raw = await ctx.registry.call("memory_handoff_claim", {});
          ctx.state.data.claimedHandoff = JSON.parse(raw);
          return { ok: true };
        },
        next: () => "LAST",
      },
      LAST: {
        async run(ctx) {
          await ctx.agent("main", "conclua");
          if (failLast.value) throw new LLMError("503 do proxy", 503);
          const claimed = ctx.state.data.claimedHandoff as MemoryHandoff | null;
          await ctx.registry.call("memory_handoff_create", {
            title: "retorno",
            body: `a partir de: ${claimed?.title ?? "nada"}`,
          });
          return { ok: true };
        },
        next: () => "DONE",
      },
    },
  };
}

async function interruptAndResume() {
  const client = new FakeClient();
  let claims = 0;
  const claim = client.handoffClaim.bind(client);
  client.handoffClaim = async () => {
    claims += 1;
    return claim();
  };
  const { root, ctx } = await fixture(client);
  const fail = { value: true };
  const first = await runWorkflow(roundtrip(fail), ctx, { profiles: {} });
  const createdOnInterrupt = [...client.created];
  fail.value = false;
  const runDir = join(root, ".hx", "runs", "r2");
  mkdirSync(runDir, { recursive: true });
  const extras: (string | undefined)[] = [];
  const base: Omit<Ctx, "state"> = {
    cfg: ctx.cfg,
    input: ctx.input,
    hooks: ctx.hooks,
    registry: ctx.registry,
    budget: ctx.budget,
    worker: ctx.worker,
    gates: ctx.gates,
    sh: ctx.sh,
    runDir,
    log: new EventLog(runDir),
    spend: new Spend(),
    agent: async (_p, _t, opts = {}) => {
      extras.push(opts.handoff);
      return { ok: true, output: "", iterations: 1, reason: "completed" };
    },
  };
  const resumed = await resumeWorkflow(roundtrip(fail), base, loadResumeState(ctx.runDir), {
    profiles: {},
  });
  return { client, claims: () => claims, first, resumed, createdOnInterrupt, extras };
}

test("Q24.4: resume não reivindica de novo o handoff do ai-memory (single-use preservado no state)", async () => {
  const r = await interruptAndResume();
  expect(r.first.outcome).toBe("halted_llm_error");
  expect(r.resumed.outcome).toBe("completed");
  expect(r.claims()).toBe(1);
  expect(r.client.created).toEqual([
    { project: "hx", title: "retorno", body: "a partir de: handoff anterior", tags: undefined },
  ]);
});

test("Q24.5: interrupção não cria handoff no ai-memory; o de retomada fica só no handoff do agente", async () => {
  const r = await interruptAndResume();
  expect(r.createdOnInterrupt).toEqual([]);
  expect(r.extras[0]).toContain("Resuming run r1");
  for (const created of r.client.created) expect(created.body).not.toContain("Resuming run");
  expect(r.client.observations.some((o) => JSON.stringify(o).includes("Resuming run"))).toBe(false);
});
