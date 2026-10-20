// Skill `hx-authoring-workflows`: o exemplo copiável (`fix-failing-tests.ts`) carrega pelo
// caminho real dos workflows de projeto e percorre cada aresta do grafo.
import { expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import exemplo from "../../.ai/skills/hx-authoring-workflows/fix-failing-tests.ts";
import { loadConfig } from "../../src/config/index.ts";
import { HookRegistry } from "../../src/hooks/registry.ts";
import { Spend } from "../../src/kernel/budget.ts";
import { EventLog } from "../../src/kernel/events.ts";
import type { AgentProfile } from "../../src/subagents/profiles.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import { type GateResult, ValidationReport } from "../../src/validation/gates.ts";
import { WorkflowRegistry, loadProjectWorkflows } from "../../src/workflows/registry.ts";
import { createRunState, runWorkflow } from "../../src/workflows/runner.ts";
import type { Ctx, Workflow } from "../../src/workflows/types.ts";

const EXEMPLO = join(
  import.meta.dir,
  "../../.ai/skills/hx-authoring-workflows/fix-failing-tests.ts",
);

// O tipo local do exemplo precisa continuar compatível com o contrato real.
const contrato: Workflow = exemplo;

function gate(passed: boolean): GateResult {
  return {
    name: "test",
    passed,
    exitCode: passed ? 0 : 1,
    output: passed ? "" : "1 fail",
    skipped: false,
  };
}

async function rodar(verdicts: boolean[], opts: { semGates?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), "hx-wf-exemplo-"));
  const runDir = join(root, ".hx", "runs", "r1");
  mkdirSync(runDir, { recursive: true });
  const cfg = await loadConfig(root);
  const handoffs: string[] = [];
  const fila = [...verdicts];
  const ctx: Ctx = {
    cfg,
    input: { task: "conserta os testes" },
    log: new EventLog(runDir),
    spend: new Spend(),
    budget: cfg.budget,
    hooks: new HookRegistry(),
    registry: new ToolRegistry(),
    runDir,
    state: createRunState("r1", contrato.initial),
    agent: async (_perfil, _tarefa, o) => {
      handoffs.push(o?.handoff ?? "");
      return { ok: true, output: "", iterations: 1, reason: "completed" };
    },
    worker: async () => {
      throw new Error("não esperado");
    },
    gates: async () => new ValidationReport(opts.semGates ? [] : [gate(fila.shift() ?? false)]),
    sh: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
  };
  const profiles = { main: {} as AgentProfile };
  const summary = await runWorkflow(contrato, ctx, { profiles });
  return { summary, handoffs, max: cfg.budget.maxCorrectionLoops };
}

test("o exemplo carrega como workflow de projeto", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hx-wf-dir-"));
  copyFileSync(EXEMPLO, join(dir, "fix-failing-tests.ts"));
  const registry = new WorkflowRegistry();
  await loadProjectWorkflows(dir, true, registry);
  expect(registry.names()).toEqual(["fix-failing-tests"]);
});

test("verde de saída: DONE sem chamar o agente", async () => {
  const { summary, handoffs } = await rodar([true]);
  expect(summary.outcome).toBe("completed");
  expect(summary.phases).toEqual(["RUN_SUITE"]);
  expect(handoffs).toEqual([]);
});

test("vermelho → PATCH com a falha no handoff → verde", async () => {
  const { summary, handoffs } = await rodar([false, true]);
  expect(summary.outcome).toBe("completed");
  expect(summary.phases).toEqual(["RUN_SUITE", "PATCH", "VERIFY"]);
  expect(handoffs[0]).toContain("Gate 'test' failed");
});

test("vermelho até esgotar os laços: FAIL halted_max_corrections", async () => {
  const { summary, handoffs, max } = await rodar(Array(20).fill(false));
  expect(summary.outcome).toBe("halted_max_corrections");
  expect(handoffs).toHaveLength(max);
});

test("lista de portões vazia não conta como verde", async () => {
  const { summary } = await rodar([], { semGates: true });
  expect(summary.outcome).toBe("no_gates");
});
