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
import { type Fixture, healthy, makeFixture, syncIndex } from "../wiki/fixture.ts";

let fx: Fixture;
beforeEach(() => {
  fx = makeFixture();
  healthy(fx);
  fx.write("AGENTS.md", "# Regras\nuse tabs\n");
  for (const name of ["main", "security-reviewer", "oracle", "planner", "curator"]) {
    fx.write(
      `.ai/agents/${name}.md`,
      `---\nname: ${name}\ndescription: d\ntools: read_file\n---\nprompt de ${name}\n`,
    );
  }
  fx.write("config.toml", '[operations]\nbackend = "local"\n');
});
afterEach(() => fx.cleanup());

async function firstMessages(
  calls: { profile: string; wiki?: boolean }[],
  task = "tarefa",
): Promise<string[]> {
  const cfg = await loadConfig(fx.root);
  const log = new EventLog(fx.root, { echo: false });
  const blocks = new ProjectContext(cfg, log).block({}, undefined, task);
  const state = createRunState("r1", "IMPLEMENT");
  state.data.context = blocks.stable;
  state.data.contextTail = blocks.volatile;
  state.data.wikiCatalog = blocks.wikiCatalog;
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

test("P2 (C2): wiki grande → main com <wiki> enxuto; planner e curator com o inteiro", async () => {
  for (let n = 10; n < 40; n++) {
    fx.write(
      `docs/adr/ADR-00${n}-p${n}.md`,
      `# ADR-00${n}: Pagina numero${n}\n\n- **Status:** accepted\n- **Date:** 2026-10-01\n\n## Context\nx\n`,
    );
  }
  syncIndex(fx);
  const [main, planner, curator] = await firstMessages(
    [{ profile: "main" }, { profile: "planner" }, { profile: "curator" }],
    "Ajuste a Pagina numero17",
  );
  expect(main).toContain("ADR-0017 [accepted] Pagina numero17");
  expect(main).not.toContain("numero18");
  expect(main).toContain("the full catalog is docs/index.md");
  for (const full of [planner, curator]) {
    expect(full).toContain("numero17");
    expect(full).toContain("numero18");
    expect(full).not.toContain("the full catalog is docs/index.md");
  }
  // nada casa → o main recebe o catálogo inteiro (fallback)
  const [fallback] = await firstMessages([{ profile: "main" }], "xyz qwerty");
  expect(fallback).toContain("numero18");
});
