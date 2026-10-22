// Rota de estado (ADR-0033, rota T): run que começa num merge parado (a condição do
// `<merge_in_progress>`, KIT X7) recebe o corpo de `conflitos-de-merge` no `main` (IMPLEMENT e
// CORRECT) e na 1ª mensagem do gerente no `--agentic`; um run comum não recebe nada.
import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import { HookRegistry } from "../../src/hooks/registry.ts";
import { Spend, defaultBudget } from "../../src/kernel/budget.ts";
import { EventLog } from "../../src/kernel/events.ts";
import { managerFirstMessage } from "../../src/orchestrator/agentic-run.ts";
import { type WorkflowCtxWiring, workflowCtx } from "../../src/orchestrator/workflow-ctx.ts";
import type { Skill } from "../../src/skills/loader.ts";
import { STATE_ROUTES, stateRoutedSkillsText } from "../../src/skills/routing.ts";
import type { AgentProfile } from "../../src/subagents/profiles.ts";
import type { Tool } from "../../src/tools/registry.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import { createRunState } from "../../src/workflows/runner.ts";
import type { Workflow } from "../../src/workflows/types.ts";

const BODY = "CORPO-DO-CONFLITO";
const SKILLS: Record<string, Skill> = {
  "conflitos-de-merge": { name: "conflitos-de-merge", description: "d", path: "p", body: BODY },
};

const prof = (name: string, eager: string[] = []): AgentProfile => ({
  name,
  description: "d",
  model: null,
  tools: [],
  systemPrompt: "s",
  maxIterations: 2,
  runtime: "model",
  eagerSkills: eager,
});

test("rota de estado: só com merge parado, só main IMPLEMENT/CORRECT e manager RUN", () => {
  const on = (profile: string, phase: string, merge = true) =>
    stateRoutedSkillsText({ profile, phase, mergeInProgress: merge }, SKILLS);
  for (const [p, ph] of [
    ["main", "IMPLEMENT"],
    ["main", "CORRECT"],
    ["manager", "RUN"],
  ] as const) {
    expect(on(p, ph)).toContain('Before editing, call skill_open("conflitos-de-merge")');
    expect(on(p, ph, false)).toBe("");
  }
  for (const [p, ph] of [
    ["main", "DOCUMENT"],
    ["reviewer", "REVIEW"],
    ["main", "PLAN"],
    ["manager", "IMPLEMENT"],
  ] as const) {
    expect(on(p, ph)).toBe("");
  }
  // sem a skill no run (braço "without", projeto que a removeu): nenhuma linha
  expect(
    stateRoutedSkillsText({ profile: "main", phase: "IMPLEMENT", mergeInProgress: true }, {}),
  ).toBe("");
  expect(STATE_ROUTES.map((r) => r.skill)).toEqual(["conflitos-de-merge", "frontend-web"]);
});

test("rota de estado: --ui com contrato aplicado nomeia frontend-web só ao main no IMPLEMENT/CORRECT", () => {
  const ui = {
    "frontend-web": SKILLS["conflitos-de-merge"],
    "conflitos-de-merge": SKILLS["conflitos-de-merge"],
  };
  const on = (profile: string, phase: string, uiDesign: boolean, mergeInProgress = false) =>
    stateRoutedSkillsText({ profile, phase, mergeInProgress, uiDesign }, ui);
  for (const ph of ["IMPLEMENT", "CORRECT"]) {
    const text = on("main", ph, true);
    expect(text).toContain('Before editing, call skill_open("frontend-web")');
    expect(text).not.toContain("conflitos-de-merge");
  }
  expect(on("main", "IMPLEMENT", false)).toBe("");
  expect(on("manager", "RUN", true)).toBe("");
  expect(on("main", "PLAN", true)).toBe("");
  // os dois gatilhos juntos: as duas skills, na ordem da tabela
  const both = on("main", "IMPLEMENT", true, true);
  expect(both.indexOf("conflitos-de-merge")).toBeLessThan(both.indexOf("frontend-web"));
});

async function mainMessages(phases: string[], merge: boolean, skills = SKILLS) {
  const root = mkdtempSync(join(tmpdir(), "hx-merge-route-"));
  writeFileSync(join(root, "config.toml"), '[operations]\nbackend = "local"\n');
  const cfg = await loadConfig(root);
  const seen: string[] = [];
  const runner = {
    run: async (_p: AgentProfile, _t: ToolRegistry, task: string) => {
      seen.push(task);
      return { ok: true, output: "", iterations: 1, reason: "completed" };
    },
  };
  const wiring = {
    cfg,
    log: new EventLog(root, { echo: false }),
    spend: new Spend(),
    hooks: new HookRegistry(),
    budget: () => defaultBudget(),
    registry: () => new ToolRegistry(),
    profiles: () => ({ main: prof("main", ["tdd"]) }),
    skills: () => skills,
    mergeInProgress: () => merge,
    images: () => [],
    withEagerSkills: (p: AgentProfile) => p,
    toolsOf: () => new ToolRegistry(),
    runnerFor: () => runner,
    budgetFor: () => defaultBudget(),
    runContextFor: () => "<run_context>\nrc\n</run_context>",
  } as unknown as WorkflowCtxWiring;
  for (const phase of phases) {
    const state = createRunState("r1", phase);
    const ctx = workflowCtx(
      wiring,
      { name: "implement" } as Workflow,
      state,
      { contract: null, ui: false, applied: false, report: null },
      {},
      {} as never,
    );
    await ctx.agent("main", "faça");
  }
  return seen;
}

test("S1: main em merge parado recebe o corpo no IMPLEMENT e no CORRECT; fora dele, não", async () => {
  const [impl, correct, doc] = await mainMessages(["IMPLEMENT", "CORRECT", "DOCUMENT"], true);
  for (const m of [impl, correct]) {
    expect(m).toContain('<skill name="conflitos-de-merge">');
    expect(m).toContain(BODY);
    expect(m?.startsWith("faça")).toBe(true);
  }
  expect(doc).toBe("faça");
  const [plain] = await mainMessages(["IMPLEMENT"], false);
  expect(plain).toBe("faça");
  expect(plain).not.toContain(BODY);
});

test("S1: gerente no --agentic recebe o corpo na 1ª mensagem só em merge parado", () => {
  const manager = prof("manager", ["orquestracao-de-time"]);
  const tools = new ToolRegistry();
  const msg = (merge: boolean) =>
    managerFirstMessage(
      { skills: () => SKILLS, mergeInProgress: () => merge },
      { task: "conclua o merge", manager, tools },
    );
  expect(msg(true)).toContain("<task>\nconclua o merge\n</task>");
  expect(msg(true)).toContain('<skill name="conflitos-de-merge">');
  expect(msg(true)).toContain(BODY);
  expect(msg(false)).toBe("<task>\nconclua o merge\n</task>");
  // perfil com skill_open: só a linha da rota, a skill ele abre
  const withOpen = new ToolRegistry();
  withOpen.add({ name: "skill_open", fn: async () => "" } as unknown as Tool);
  const open = managerFirstMessage(
    { skills: () => SKILLS, mergeInProgress: () => true },
    { task: "t", manager, tools: withOpen },
  );
  expect(open).toContain('call skill_open("conflitos-de-merge")');
  expect(open).not.toContain(BODY);
});
