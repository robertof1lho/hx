// K1: o catálogo `<wiki>` chega à primeira mensagem de quem escreve ou planeja e sai da dos passos
// que só leem e devolvem JSON (`wiki: false`, decidido em `steps.ts`). Contexto real do projeto
// (`ProjectContext.block` sobre uma wiki saudável); o runner falso só captura a mensagem.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { loadConfig } from "../../src/config/index.ts";
import { HookRegistry } from "../../src/hooks/registry.ts";
import { Spend, defaultBudget } from "../../src/kernel/budget.ts";
import { EventLog } from "../../src/kernel/events.ts";
import { ProjectContext } from "../../src/orchestrator/project-context.ts";
import { type WorkflowCtxWiring, workflowCtx } from "../../src/orchestrator/workflow-ctx.ts";
import { type AgentProfile, loadProfiles } from "../../src/subagents/profiles.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import { createRunState } from "../../src/workflows/runner.ts";
import type { Workflow } from "../../src/workflows/types.ts";
import { type Fixture, healthy, makeFixture } from "../wiki/fixture.ts";

let fx: Fixture;
beforeEach(() => {
  fx = makeFixture();
  healthy(fx);
  fx.write("AGENTS.md", "# Regras\nuse tabs\n");
  for (const name of ["main", "security-reviewer", "oracle"]) {
    fx.write(
      `.ai/agents/${name}.md`,
      `---\nname: ${name}\ndescription: d\ntools: read_file\n---\nprompt de ${name}\n`,
    );
  }
  fx.write("config.toml", '[operations]\nbackend = "local"\n');
});
afterEach(() => fx.cleanup());

async function firstMessages(calls: { profile: string; wiki?: boolean }[]): Promise<string[]> {
  const cfg = await loadConfig(fx.root);
  const log = new EventLog(fx.root, { echo: false });
  const blocks = new ProjectContext(cfg, log).block({}, undefined, "tarefa");
  const state = createRunState("r1", "IMPLEMENT");
  state.data.context = blocks.stable;
  state.data.contextTail = blocks.volatile;
  const profiles = loadProfiles([cfg.agentsDir]);
  const seen: string[] = [];
  const runner = {
    run: async (
      _p: AgentProfile,
      _t: ToolRegistry,
      task: string,
      o?: { extraContext?: string },
    ) => {
      seen.push(`${o?.extraContext ?? ""}\n\n${task}`);
      return { ok: true, output: "", iterations: 1, reason: "completed" };
    },
  };
  const wiring = {
    cfg,
    log,
    spend: new Spend(),
    hooks: new HookRegistry(),
    budget: () => defaultBudget(),
    registry: () => new ToolRegistry(),
    profiles: () => profiles,
    skills: () => ({}),
    images: () => [],
    withEagerSkills: (p: AgentProfile) => p,
    toolsOf: () => new ToolRegistry(),
    runnerFor: () => runner,
    budgetFor: () => defaultBudget(),
    runContextFor: () => "<run_context>\nrc\n</run_context>",
  } as unknown as WorkflowCtxWiring;
  const ctx = workflowCtx(
    wiring,
    { name: "implement" } as Workflow,
    state,
    { contract: null, ui: false, applied: false, report: null },
    {},
    {} as never,
  );
  for (const c of calls) {
    await ctx.agent(c.profile, "faça", c.wiki === undefined ? {} : { wiki: c.wiki });
  }
  return seen;
}

test("K1: wiki:false tira o <wiki> da primeira mensagem; o padrão e o oracle o mantêm", async () => {
  const [main, security, oracle] = await firstMessages([
    { profile: "main" },
    { profile: "security-reviewer", wiki: false },
    { profile: "oracle", wiki: true },
  ]);
  expect(main).toContain("<wiki>");
  expect(oracle).toContain("<wiki>");
  expect(security).not.toContain("<wiki>");
  expect(security).not.toContain("Catalog:");
  // o resto da mensagem fica: instruções, <run_context> e a tarefa
  expect(security).toContain("<project_instructions>");
  expect(security).toContain("<run_context>");
  expect(security?.endsWith("faça")).toBe(true);
});
