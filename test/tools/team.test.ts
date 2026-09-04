// paridade: reference/tests/test_spawn_team.py

import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Spend, defaultBudget } from "../../src/kernel/budget.ts";
import { EventLog } from "../../src/kernel/events.ts";
import type { LLMReply, Message } from "../../src/kernel/llm.ts";
import { AgentLoop } from "../../src/kernel/loop.ts";
import type { AgentProfile } from "../../src/subagents/profiles.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import { teamTools } from "../../src/tools/team.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "hx-team-"));
const prof = (name: string): AgentProfile => ({
  name,
  description: `perfil ${name}`,
  model: null,
  tools: [],
  systemPrompt: "s",
  maxIterations: 2,
  runtime: "model",
  eagerSkills: [],
});
class FakeLLM {
  defaultModel = "m";
  constructor(private byAgent: Record<string, string>) {}
  async complete(m: Message[]): Promise<LLMReply> {
    // devolve o texto do perfil pedido, inferido pelo system prompt? Simplif.: 1º texto fixo
    const sys = String(m[0]?.content ?? "");
    const key = Object.keys(this.byAgent).find((k) => sys.includes(k)) ?? "";
    return {
      content: this.byAgent[key] ?? "ok",
      toolCalls: [],
      raw: null,
      usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 },
      provider: null,
    };
  }
}

function deps(over: Partial<import("../../src/tools/team.ts").TeamDeps> = {}) {
  const log = new EventLog(tmp(), { echo: false });
  const spend = new Spend();
  const budget = defaultBudget();
  const llm = new FakeLLM({ a: "feito por a", b: "feito por b" });
  return {
    log,
    budget,
    depth: 0,
    profiles: { manager: prof("manager"), a: prof("a"), b: prof("b") },
    toolRegistry: new ToolRegistry(),
    skillsTools: [],
    runnerFactory: (p: AgentProfile, d: number) =>
      new AgentLoop(llm as never, log, spend, budget, { depth: d }),
    withEagerSkills: (p: AgentProfile) => ({ ...p, systemPrompt: p.name }),
    ...over,
  };
}

test("spawn_team roda as tarefas e junta os relatórios", async () => {
  const [spawn] = teamTools(deps());
  const out = await spawn!.fn({
    assignments: JSON.stringify([
      { agent: "a", task: "tarefa A" },
      { agent: "b", task: "tarefa B" },
    ]),
  });
  expect(out).toContain("## a ✓");
  expect(out).toContain("feito por a");
  expect(out).toContain("## b ✓");
  expect(out).toContain("feito por b");
});

test("spawn_team: assignments inválido → ERRO; profundidade máxima → BLOQUEADO", async () => {
  const [spawn] = teamTools(deps());
  expect(await spawn!.fn({ assignments: "{}" })).toMatch(/ERRO/);
  const [spawnDeep] = teamTools(deps({ depth: 9, budget: defaultBudget({ maxSubagentDepth: 2 }) }));
  expect(await spawnDeep!.fn({ assignments: JSON.stringify([{ agent: "a", task: "x" }]) })).toMatch(
    /^BLOQUEADO/,
  );
});
