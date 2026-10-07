// SPEC-0011 §7: state.json e report.json registram workers (sem segredos — F35).
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import type { LLMReply } from "../../src/kernel/llm.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";
import type { Workflow } from "../../src/workflows/types.ts";

const SECRET = "valor-secreto-plantado-W2C-123456";

const reply = (content: string): LLMReply => ({
  content,
  toolCalls: [],
  raw: null,
  usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.0001 },
  provider: null,
});

async function runWithWorker() {
  const d = mkdtempSync(join(tmpdir(), "hx-wstate-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  mkdirSync(join(d, "src"));
  writeFileSync(
    join(d, ".ai", "agents", "main.md"),
    "---\nname: main\ndescription: d\ntools: read_file\n---\nprompt\n",
  );
  writeFileSync(
    join(d, ".ai", "workers.toml"),
    '[workers.reader]\nbase = "reader"\nread_paths = ["src/**"]\ntools = ["read_file"]\nmax_retries = 1\n',
  );
  writeFileSync(
    join(d, "config.toml"),
    '[operations]\nbackend = "local"\n[models]\nmain = "fake/coder"\n',
  );
  process.env.HX_W2C_PLANTED = SECRET;
  let calls = 0;
  const fake = {
    defaultModel: "fake/coder",
    async complete(): Promise<LLMReply> {
      calls += 1;
      // 1ª tentativa: erro transitório (retry); a mensagem carrega o segredo.
      if (calls === 1) throw new Error(`timeout falando com ${SECRET}`);
      return reply(`feito ${SECRET}`);
    },
  };
  const orch = new Orchestrator(await loadConfig(d), {
    echo: false,
    workerDeps: { sandboxFor: (ops) => ops, retryDelayMs: 0 },
  });
  orch.llm = fake as never;
  orch.rebuildRegistry();
  const wf: Workflow = {
    name: "delegate",
    describe: "delega a um worker",
    input: { type: "object", properties: {}, additionalProperties: true },
    initial: "WORK",
    phases: {
      WORK: {
        async run(ctx) {
          const r = await ctx.worker("reader", `leia src usando ${SECRET}`);
          return { ok: r.ok };
        },
        next: () => "DONE",
      },
    },
  };
  orch.workflows.register(wf);
  await orch.runWorkflow("delegate", {});
  const read = (f: string) => readFileSync(join(orch.runDir, f), "utf8");
  return { state: read("state.json"), report: read("report.json") };
}

test("C2: run com worker grava o estado do worker em state.json", async () => {
  const { state } = await runWithWorker();
  const parsed = JSON.parse(state) as { workers: Record<string, Record<string, unknown>> };
  const workers = Object.values(parsed.workers);
  expect(workers).toHaveLength(1);
  const w = workers[0] ?? {};
  expect(w.name).toBe("reader");
  expect(w.profile).toBe("reader");
  expect(w.status).toBe("completed");
  expect(w.attempt).toBe(2);
  expect(w.retries).toBe(1);
  expect(w.outcome).toBe("completed");
  expect(w.iterations).toBe(1);
});

test("C3: report.json traz o resumo de workers (contagens, outcome, retries)", async () => {
  const { report } = await runWithWorker();
  const r = JSON.parse(report) as {
    outcome: string;
    workers: {
      total: number;
      completed: number;
      failed: number;
      running: number;
      items: Record<string, unknown>[];
    };
  };
  expect(r.outcome).toBeDefined();
  expect(r.workers.total).toBe(1);
  expect(r.workers.completed).toBe(1);
  expect(r.workers.failed).toBe(0);
  expect(r.workers.running).toBe(0);
  const item = r.workers.items[0] ?? {};
  expect(item).toMatchObject({
    name: "reader",
    profile: "reader",
    status: "completed",
    attempts: 2,
    retries: 1,
    outcome: "completed",
    events: "events.jsonl",
  });
  expect(item.grantSummary).toEqual([]);
});

test("C4: state.json e report.json não contêm valor de env plantado (F35)", async () => {
  const { state, report } = await runWithWorker();
  expect(state).not.toContain(SECRET);
  expect(report).not.toContain(SECRET);
});
