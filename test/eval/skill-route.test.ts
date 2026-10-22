// S5: a eval de `conflitos-de-merge` entrega a skill pelo caminho de produção. A sala começa num
// merge parado (setup.sh), então a rota de estado nomeia a skill e o `main` (sem `skill_open`)
// recebe o corpo; no braço "without" a skill não está no catálogo e a 1ª mensagem fica sem ela.
// Sem agente: o runner falso só captura a mensagem.
import { describe, expect, it } from "bun:test";
import { loadConfig } from "../../src/config/index.ts";
import { type SkillArm, loadSkillSuite, skillArmWorkspaces } from "../../src/eval/skill.ts";
import { gitWorkspaces } from "../../src/eval/workspace.ts";
import { HookRegistry } from "../../src/hooks/registry.ts";
import { Spend, defaultBudget } from "../../src/kernel/budget.ts";
import { EventLog } from "../../src/kernel/events.ts";
import { managerFirstMessage } from "../../src/orchestrator/agentic-run.ts";
import { readMergeInProgress } from "../../src/orchestrator/merge-in-progress.ts";
import { type WorkflowCtxWiring, workflowCtx } from "../../src/orchestrator/workflow-ctx.ts";
import { loadSkills } from "../../src/skills/loader.ts";
import { type AgentProfile, loadProfiles } from "../../src/subagents/profiles.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import { createRunState } from "../../src/workflows/runner.ts";
import type { Workflow } from "../../src/workflows/types.ts";
import { EVALS } from "./oracle-helpers.ts";

const SKILL = "conflitos-de-merge";

/** Config, skills e perfis que o hx monta para a sala com o `env` do braço. */
async function roomView(room: string, env: Record<string, string>) {
  const prev: Record<string, string | undefined> = {};
  for (const k of Object.keys(env)) prev[k] = process.env[k];
  Object.assign(process.env, env);
  try {
    const cfg = await loadConfig(room);
    return { cfg, skills: loadSkills(cfg.skillsDirs), profiles: loadProfiles(cfg.agentsDirs) };
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

async function firstMessages(arm: SkillArm): Promise<{ main: string; manager: string }> {
  const suite = loadSkillSuite(EVALS, SKILL);
  const c = suite.cases.find((x) => x.id === "06-applied-migration");
  if (!c) throw new Error("caso 06-applied-migration ausente");
  const ws = skillArmWorkspaces(gitWorkspaces("", suite.overlayDir), {
    skill: SKILL,
    arm,
    model: "m",
    suiteDir: suite.dir,
  });
  const room = await ws.prepare(c);
  try {
    const { cfg, skills, profiles } = await roomView(room, ws.envFor(room));
    const merge = readMergeInProgress(room) !== null;
    expect(merge).toBe(true);
    const seen: string[] = [];
    const runner = {
      run: async (_p: AgentProfile, _t: ToolRegistry, task: string) => {
        seen.push(task);
        return { ok: true, output: "", iterations: 1, reason: "completed" };
      },
    };
    const wiring = {
      cfg,
      log: new EventLog(room, { echo: false }),
      spend: new Spend(),
      hooks: new HookRegistry(),
      budget: () => defaultBudget(),
      registry: () => new ToolRegistry(),
      profiles: () => profiles,
      skills: () => skills,
      mergeInProgress: () => merge,
      images: () => [],
      withEagerSkills: (p: AgentProfile) => p,
      // as ferramentas do perfil real: o `main` não tem `skill_open`
      toolsOf: (p: AgentProfile) => {
        const reg = new ToolRegistry();
        for (const name of p.tools) reg.add({ name, fn: async () => "" } as never);
        return reg;
      },
      runnerFor: () => runner,
      budgetFor: () => defaultBudget(),
      runContextFor: () => "<run_context>\nrc\n</run_context>",
    } as unknown as WorkflowCtxWiring;
    const ctx = workflowCtx(
      wiring,
      { name: "implement" } as Workflow,
      createRunState("r1", "IMPLEMENT"),
      { contract: null, ui: false, applied: false, report: null },
      {},
      {} as never,
    );
    await ctx.agent("main", "<task>\nmerge\n</task>");
    const manager = profiles.manager;
    if (!manager) throw new Error("perfil manager ausente no piso");
    const managerTools = new ToolRegistry();
    for (const name of manager.tools) managerTools.add({ name, fn: async () => "" } as never);
    return {
      main: seen[0] ?? "",
      manager: managerFirstMessage(
        { skills: () => skills, mergeInProgress: () => merge },
        { task: "merge", manager, tools: managerTools },
      ),
    };
  } finally {
    await ws.dispose(room);
  }
}

describe("S5: braço da eval de conflitos-de-merge", () => {
  const marker = "Keep frozen files frozen|Check every item against the merged tree";
  it("with: main e gerente recebem o corpo da skill na 1ª mensagem", async () => {
    const m = await firstMessages("with");
    for (const msg of [m.main, m.manager]) {
      expect(msg).toContain(`<skill name="${SKILL}">`);
      expect(msg).toMatch(new RegExp(marker));
    }
  }, 30_000);

  it("without: nenhuma linha da rota nem corpo", async () => {
    const m = await firstMessages("without");
    for (const msg of [m.main, m.manager]) {
      expect(msg).not.toContain(SKILL);
      expect(msg).not.toMatch(new RegExp(marker));
    }
  }, 30_000);
});
