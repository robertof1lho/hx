// SPEC-0014 R1: zero portões não é "tudo verde". O run segue (implement não bloqueia), mas
// emite `gates_empty` e o report.json lista o aviso; com portão configurado, nada muda.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import type { LLMReply } from "../../src/kernel/llm.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";
import { noGates } from "../../src/validation/gates.ts";
import type { Workflow } from "../../src/workflows/types.ts";

const reply = (content: string): LLMReply => ({
  content,
  toolCalls: [],
  raw: null,
  usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 },
  provider: null,
});

function projeto(validation: string): string {
  const d = mkdtempSync(join(tmpdir(), "hx-gates-empty-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  writeFileSync(
    join(d, ".ai", "agents", "main.md"),
    "---\nname: main\ndescription: d\ntools: read_file\n---\nprompt\n",
  );
  writeFileSync(
    join(d, "config.toml"),
    `[operations]\nbackend = "local"\n[models]\nmain = "fake/coder"\n${validation}`,
  );
  return d;
}

// Workflow mínimo que valida pelos portões do projeto (como o VALIDATE do implement).
const validaWf: Workflow = {
  name: "valida",
  describe: "d",
  input: { type: "object", properties: {}, additionalProperties: true },
  initial: "VALIDATE",
  phases: {
    VALIDATE: {
      async run(ctx) {
        const report = await ctx.gates();
        return { ok: report.passed };
      },
      next: () => "DONE",
    },
  },
};

async function executa(validation: string) {
  const orch = new Orchestrator(await loadConfig(projeto(validation)), { echo: false });
  orch.llm = { defaultModel: "fake/coder", complete: async () => reply("feito") } as never;
  orch.rebuildRegistry();
  orch.workflows.register(validaWf);
  const summary = await orch.runWorkflow("valida", {});
  const report = JSON.parse(readFileSync(join(orch.runDir, "report.json"), "utf8"));
  const events = readFileSync(join(orch.runDir, "events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as { kind: string; [k: string]: unknown });
  return { summary, report, events };
}

test("SPEC-0014 R1: noGates — vazio ou tudo desabilitado conta como sem portões", () => {
  expect(noGates([])).toBe(true);
  expect(noGates([{ name: "t", cmd: "x", enabled: false }])).toBe(true);
  expect(noGates([{ name: "t", cmd: "x" }])).toBe(false);
  expect(noGates([{ name: "t", cmd: "x", enabled: true }])).toBe(false);
});

test("SPEC-0014 R1: sem portões o run segue, emite gates_empty e o report lista o aviso", async () => {
  const { summary, report, events } = await executa("");
  expect(summary.outcome).toBe("completed");
  expect(events.filter((e) => e.kind === "gates_empty")).toEqual([
    expect.objectContaining({ workflow: "valida", allowNoGates: false }),
  ]);
  expect(report.warnings).toContain("gates_empty");
});

test("SPEC-0014 R1: allow_no_gates não cala o aviso (só libera o commit)", async () => {
  const { report, events } = await executa("[validation]\nallow_no_gates = true\n");
  expect(events.find((e) => e.kind === "gates_empty")).toMatchObject({ allowNoGates: true });
  expect(report.warnings).toContain("gates_empty");
});

test("SPEC-0014 R1: com portão configurado não há gates_empty", async () => {
  const { report, events } = await executa('[[validation.gates]]\nname = "ok"\ncmd = "true"\n');
  expect(events.some((e) => e.kind === "gates_empty")).toBe(false);
  expect(report.warnings ?? []).not.toContain("gates_empty");
});

test("SPEC-0014 R1: --agentic sem portões — commit recusado e report com gates_empty", async () => {
  const dir = projeto("");
  writeFileSync(
    join(dir, ".ai", "agents", "manager.md"),
    "---\nname: manager\ndescription: d\ntools: commit\n---\ngerente\n",
  );
  const script: LLMReply[] = [
    {
      ...reply(""),
      content: null,
      toolCalls: [{ id: "c1", name: "commit", arguments: '{"message":"m"}' }],
    },
    reply("pronto"),
  ];
  const orch = await Orchestrator.create(await loadConfig(dir), { echo: false });
  orch.llm = {
    defaultModel: "fake/coder",
    complete: async () => script.shift() ?? reply("fim"),
  } as never;
  orch.rebuildRegistry();
  const summary = await orch.runAgentic("tarefa");
  const report = JSON.parse(readFileSync(join(summary.runDir, "report.json"), "utf8"));
  const events = readFileSync(join(summary.runDir, "events.jsonl"), "utf8");
  expect(report.warnings).toContain("gates_empty");
  expect(events).toContain('"kind":"gates_empty"');
  expect(events).toContain('"reason":"gates_empty"'); // o commit_attempt recusado
  expect(summary.outcome).not.toBe("completed");
});

test("SPEC-0014 R1: loadConfig lê [validation] allow_no_gates (padrão falso)", async () => {
  expect((await loadConfig(projeto(""))).allowNoGates).toBe(false);
  const on = await loadConfig(projeto("[validation]\nallow_no_gates = true\n"));
  expect(on.allowNoGates).toBe(true);
});
