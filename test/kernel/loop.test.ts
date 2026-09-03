import { expect, test } from "bun:test";
// paridade: reference/tests/test_loop_steering.py (parcial), test_loop_budget.py
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Spend, defaultBudget } from "../../src/kernel/budget.ts";
import { EventLog } from "../../src/kernel/events.ts";
import type { LLMReply, Message } from "../../src/kernel/llm.ts";
import { AgentLoop } from "../../src/kernel/loop.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "hx-"));
const reply = (o: Partial<LLMReply>): LLMReply => ({
  content: null,
  toolCalls: [],
  raw: null,
  usage: { inputTokens: 10, outputTokens: 2, costUsd: 0 },
  provider: null,
  ...o,
});
const profile = (maxIterations = 5) => ({
  name: "t",
  description: "d",
  model: null,
  tools: [],
  systemPrompt: "s",
  maxIterations,
  runtime: "model",
  eagerSkills: [],
});
class FakeLLM {
  seen: Message[][] = [];
  constructor(private script: LLMReply[]) {}
  async complete(messages: Message[]) {
    this.seen.push(structuredClone(messages));
    return this.script.shift()!;
  }
}

test("encerra quando o modelo devolve texto sem tool call", async () => {
  const llm = new FakeLLM([reply({ content: "pronto" })]);
  const loop = new AgentLoop(
    llm,
    new EventLog(tmp(), { echo: false }),
    new Spend(),
    defaultBudget(),
  );
  const r = await loop.run(profile(), new ToolRegistry(), "faça");
  expect(r.ok).toBe(true);
  expect(r.output).toBe("pronto");
  expect(r.reason).toBe("completed");
});

test("erro de ferramenta vira texto, nao derruba o loop", async () => {
  const reg = new ToolRegistry();
  reg.add({
    name: "boom",
    description: "d",
    parameters: { type: "object", properties: {} },
    fn: () => {
      throw new Error("x");
    },
  });
  const llm = new FakeLLM([
    reply({ toolCalls: [{ id: "1", name: "boom", arguments: "{}" }] }),
    reply({ content: "segui" }),
  ]);
  const loop = new AgentLoop(
    llm,
    new EventLog(tmp(), { echo: false }),
    new Spend(),
    defaultBudget(),
  );
  const r = await loop.run(profile(), reg, "faça");
  expect(r.ok).toBe(true);
  const toolMsg = llm.seen[1]!.find((m) => m.role === "tool");
  expect(String(toolMsg?.content)).toMatch(/^ERRO ao executar 'boom'/);
});

test("continueFrom: continua de um historico dado, ignora task", async () => {
  const llm = new FakeLLM([reply({ content: "ok" })]);
  const loop = new AgentLoop(
    llm,
    new EventLog(tmp(), { echo: false }),
    new Spend(),
    defaultBudget(),
  );
  const hist: Message[] = [
    { role: "system", content: "s" },
    { role: "user", content: "turno anterior" },
  ];
  await loop.run(profile(), new ToolRegistry(), "", { continueFrom: hist });
  expect(llm.seen[0]!.some((m) => m.content === "turno anterior")).toBe(true);
  expect(llm.seen[0]!.some((m) => m.content === "")).toBe(false);
});

test("orcamento estoura e o loop para com reason budget_exceeded", async () => {
  const llm = new FakeLLM(
    Array.from({ length: 10 }, () =>
      reply({
        toolCalls: [{ id: "x", name: "noop", arguments: "{}" }],
        usage: { inputTokens: 1000, outputTokens: 200, costUsd: 0.2 },
      }),
    ),
  );
  const reg = new ToolRegistry();
  reg.add({
    name: "noop",
    description: "d",
    parameters: { type: "object", properties: {} },
    fn: () => "ok",
  });
  const loop = new AgentLoop(
    llm,
    new EventLog(tmp(), { echo: false }),
    new Spend(),
    defaultBudget({ maxUsd: 0.35 }),
  );
  const r = await loop.run(profile(10), reg, "loop");
  expect(r.reason).toBe("budget_exceeded");
  expect(r.iterations).toBeLessThanOrEqual(4);
});

test("budget_warning: emite uma vez ao cruzar warnUsd, loop segue até o fim normal", async () => {
  const runDir = tmp();
  const script = [
    reply({
      toolCalls: [{ id: "1", name: "noop", arguments: "{}" }],
      usage: { inputTokens: 10, outputTokens: 2, costUsd: 0.06 },
    }),
    reply({
      toolCalls: [{ id: "2", name: "noop", arguments: "{}" }],
      usage: { inputTokens: 10, outputTokens: 2, costUsd: 0.06 },
    }),
    reply({ content: "pronto", usage: { inputTokens: 10, outputTokens: 2, costUsd: 0.06 } }),
  ];
  const reg = new ToolRegistry();
  reg.add({
    name: "noop",
    description: "d",
    parameters: { type: "object", properties: {} },
    fn: () => "ok",
  });
  const loop = new AgentLoop(
    new FakeLLM(script),
    new EventLog(runDir, { echo: false }),
    new Spend(),
    defaultBudget({ warnUsd: 0.1, maxUsd: 10 }),
  );
  const r = await loop.run(profile(5), reg, "x");
  expect(r.reason).toBe("completed"); // não parou
  const events = readFileSync(join(runDir, "events.jsonl"), "utf8");
  const warns = events.split("\n").filter((l) => l.includes('"budget_warning"'));
  expect(warns.length).toBe(1); // cruzou 0.1 na 2ª iteração (0.12), só 1 evento apesar da 3ª também estar acima
  expect(warns[0]).toContain('"limit":"warnUsd"');
});
