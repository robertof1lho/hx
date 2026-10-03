import { expect, test } from "bun:test";
// paridade: reference/tests/test_subagent.py (parcial)
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Spend, childBudgetFrom, defaultBudget } from "../../src/kernel/budget.ts";
import { EventLog } from "../../src/kernel/events.ts";
import type { LLMReply, Message } from "../../src/kernel/llm.ts";
import type { AgentProfile } from "../../src/subagents/profiles.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import { subagentTools } from "../../src/tools/subagent.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "hx-sa-"));
const textReply = (content: string): LLMReply => ({
  content,
  toolCalls: [],
  raw: null,
  usage: { inputTokens: 5, outputTokens: 2, costUsd: 0 },
  provider: null,
});
class FakeLLM {
  defaultModel = "m";
  constructor(private script: LLMReply[]) {}
  async complete(_m: Message[]) {
    return this.script.shift()!;
  }
}
const prof = (name: string, over: Partial<AgentProfile> = {}): AgentProfile => ({
  name,
  description: `perfil ${name}`,
  model: null,
  tools: [],
  systemPrompt: "s",
  maxIterations: 3,
  runtime: "model",
  eagerSkills: [],
  ...over,
});

function deps(over: Record<string, unknown> = {}) {
  return {
    llm: new FakeLLM([textReply("achei o arquivo X")]),
    log: new EventLog(tmp(), { echo: false }),
    spend: new Spend(),
    budget: defaultBudget(),
    depth: 0,
    profiles: { main: prof("main"), researcher: prof("researcher") },
    toolRegistry: new ToolRegistry(),
    skillsTools: [],
    ...over,
  };
}

test("delegate roda o loop-filho e devolve só o relatório", async () => {
  const [delegate] = subagentTools(deps());
  const out = await delegate!.fn({ agent: "researcher", task: "ache o X" });
  expect(out).toContain("[relatório de researcher | ok=true | iterações=1]");
  expect(out).toContain("achei o arquivo X");
});

test("delegate: agente desconhecido vira ERRO", async () => {
  const [delegate] = subagentTools(deps());
  expect(await delegate!.fn({ agent: "ninguem", task: "x" })).toMatch(/^ERRO: agente 'ninguem'/);
});

test("delegate: main não é delegável", async () => {
  const [delegate] = subagentTools(deps());
  expect(await delegate!.fn({ agent: "main", task: "x" })).toMatch(/^ERRO: agente 'main'/);
});

test("delegate: profundidade máxima bloqueia", async () => {
  const [delegate] = subagentTools(deps({ depth: 2 }));
  expect(await delegate!.fn({ agent: "researcher", task: "x" })).toMatch(/^BLOQUEADO/);
});

const delegateEvent = async (log: EventLog) =>
  (await Bun.file(log.path).text())
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as Record<string, unknown>)
    .find((e) => e.kind === "delegate");

test("Q15.1: delegate.childBudgetUsd = maxUsd do runner filho", async () => {
  const log = new EventLog(tmp(), { echo: false });
  const spend = new Spend();
  spend.usd = 1; // com gasto prévio, childBudgetFrom difere de childBudget
  const budget = defaultBudget({ maxUsd: 10 });
  const [delegate] = subagentTools(deps({ log, spend, budget }));
  await delegate!.fn({ agent: "researcher", task: "x" });
  expect((await delegateEvent(log))?.childBudgetUsd).toBe(
    childBudgetFrom(budget, spend, 0.3).maxUsd,
  );

  // com runnerFactory, vale o teto que o runner devolvido carrega
  const log2 = new EventLog(tmp(), { echo: false });
  const [d2] = subagentTools(
    deps({
      log: log2,
      runnerFactory: () => ({
        budget: { ...budget, maxUsd: 0.42 },
        run: async () => ({ ok: true, output: "o", iterations: 1, reason: "" }),
      }),
    }),
  );
  await d2!.fn({ agent: "researcher", task: "x" });
  expect((await delegateEvent(log2))?.childBudgetUsd).toBe(0.42);
});
