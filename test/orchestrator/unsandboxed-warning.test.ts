// SPEC-0013 Q31.1: backend efetivo local grava `warnings: ["unsandboxed_run"]` no report e no state.
// A4.4: ctx.worker aceita `model` (integra com WorkerRunOptions.model da trilha A1).
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import type { LLMReply } from "../../src/kernel/llm.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";
import type { Workflow } from "../../src/workflows/types.ts";

const reply = (content: string): LLMReply => ({
  content,
  toolCalls: [],
  raw: null,
  usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 },
  provider: null,
});

function projeto(backend: string): string {
  const d = mkdtempSync(join(tmpdir(), "hx-unsb-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  mkdirSync(join(d, "src"));
  writeFileSync(
    join(d, ".ai", "agents", "main.md"),
    "---\nname: main\ndescription: d\ntools: read_file\n---\nprompt\n",
  );
  writeFileSync(
    join(d, ".ai", "workers.toml"),
    '[workers.reader]\nbase = "reader"\nread_paths = ["src/**"]\ntools = ["read_file"]\n',
  );
  writeFileSync(
    join(d, "config.toml"),
    `[operations]\nbackend = "${backend}"\n[models]\nmain = "fake/coder"\n`,
  );
  return d;
}

const wf = (withModel: boolean): Workflow => ({
  name: "w",
  describe: "d",
  input: { type: "object", properties: {}, additionalProperties: true },
  initial: "WORK",
  phases: {
    WORK: {
      async run(ctx) {
        const r = await ctx.worker("reader", "leia", withModel ? { model: "fake/forte" } : {});
        return { ok: r.ok };
      },
      next: () => "DONE",
    },
  },
});

async function executa(backend: string, withModel = false) {
  const d = projeto(backend);
  const orch = new Orchestrator(await loadConfig(d), {
    echo: false,
    workerDeps: { sandboxFor: (ops) => ops, retryDelayMs: 0 },
  });
  orch.llm = {
    defaultModel: "fake/coder",
    async complete() {
      return reply("feito");
    },
  } as never;
  orch.rebuildRegistry();
  orch.workflows.register(wf(withModel));
  await orch.runWorkflow("w", {});
  const read = (f: string) => JSON.parse(readFileSync(join(orch.runDir, f), "utf8"));
  return { orch, report: read("report.json"), state: read("state.json") };
}

test("Q31.1: backend local -> warnings unsandboxed_run no orquestrador, report e state", async () => {
  const { orch, report, state } = await executa("local");
  expect(orch.warnings).toContain("unsandboxed_run");
  expect(report.warnings).toContain("unsandboxed_run");
  expect(state.warnings).toContain("unsandboxed_run");
});

test("Q31.1: yolo + local acumula os dois avisos", async () => {
  const d = projeto("local");
  const orch = new Orchestrator(await loadConfig(d), { echo: false, yolo: true });
  expect(orch.warnings).toEqual(["yolo", "unsandboxed_run"]);
});

test.skipIf(Bun.which("ai-jail") === null)("Q31.1: backend jail -> sem o aviso", async () => {
  const d = projeto("jail");
  const orch = new Orchestrator(await loadConfig(d), { echo: false });
  expect(orch.warnings).not.toContain("unsandboxed_run");
});

test("A4.4: ctx.worker aceita `model` e o worker completa", async () => {
  const { report } = await executa("local", true);
  expect(report.outcome).toBeDefined();
  expect(report.workers.completed).toBe(1);
});

// NET.4: acesso à internet aparece no report.json (aqui recusado: endereço privado, sem rede real).
test("NET.4: report.json resume os web_access do run", async () => {
  const d = projeto("local");
  const orch = new Orchestrator(await loadConfig(d), { echo: false });
  // LLM falso: sem preflight do proxy real (a fase não chama o modelo).
  orch.llm = { defaultModel: "fake/coder", complete: async () => reply("feito") } as never;
  orch.workflows.register({
    name: "web",
    describe: "d",
    input: { type: "object", properties: {}, additionalProperties: true },
    initial: "WORK",
    phases: {
      WORK: {
        async run(ctx) {
          const out = await ctx.registry.call("web_fetch", { url: "http://10.0.0.1/" });
          return { ok: out.startsWith("BLOCKED:") };
        },
        next: () => "DONE",
      },
    },
  });
  const run = await orch.runWorkflow("web", {});
  expect(run.outcome).toBe("completed");
  const report = JSON.parse(readFileSync(join(orch.runDir, "report.json"), "utf8"));
  expect(report.webAccess).toMatchObject({ total: 1, blocked: 1 });
  expect(report.webAccess.items[0]).toMatchObject({ tool: "web_fetch", url: "http://10.0.0.1/" });
});
