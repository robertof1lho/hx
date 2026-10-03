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

// --- Q34: saída estruturada de subagente -------------------------------------

const SCHEMA = {
  type: "object",
  properties: { verdict: { type: "string", enum: ["ok", "falha"] }, score: { type: "integer" } },
  required: ["verdict", "score"],
  additionalProperties: false,
};
const completeCall = (summary: string): LLMReply => ({
  content: null,
  toolCalls: [
    { id: `c${Math.random()}`, name: "complete_task", arguments: JSON.stringify({ summary }) },
  ],
  raw: null,
  usage: { inputTokens: 5, outputTokens: 2, costUsd: 0 },
  provider: null,
});
const eventKinds = async (log: EventLog) =>
  (await Bun.file(log.path).text())
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as Record<string, unknown>)
    .map((e) => e.kind);

function structuredDeps(script: LLMReply[], seen: Message[][] = []) {
  const llm = {
    defaultModel: "m",
    async complete(m: Message[]) {
      seen.push(structuredClone(m));
      return script.shift()!;
    },
  };
  return deps({
    llm,
    profiles: { main: prof("main"), rev: prof("rev", { outputSchema: SCHEMA }) },
  });
}

test("Q34.1: perfil com output_schema termina com complete_task validado", async () => {
  const d = structuredDeps([completeCall('{"verdict":"ok","score":3}')]);
  const [delegate] = subagentTools(d);
  const out = await delegate!.fn({ agent: "rev", task: "revise" });
  expect(out).toContain("[relatório de rev | ok=true | iterações=1]");
  expect(out.split("\n").slice(1).join("\n")).toBe('{"verdict":"ok","score":3}');
});

test("Q34.1: o schema chega ao modelo no prompt do sistema", async () => {
  const seen: Message[][] = [];
  const [delegate] = subagentTools(
    structuredDeps([completeCall('{"verdict":"ok","score":1}')], seen),
  );
  await delegate!.fn({ agent: "rev", task: "revise" });
  const sys = String(seen[0]![0]!.content);
  expect(sys).toContain("complete_task");
  expect(sys).toContain('"verdict"');
});

test("Q34.1: erro de schema gera no máximo 1 nudge e o conserto é aceito", async () => {
  const seen: Message[][] = [];
  const d = structuredDeps(
    [
      completeCall('{"verdict":"talvez","score":"x"}'),
      completeCall('{"verdict":"falha","score":0}'),
    ],
    seen,
  );
  const [delegate] = subagentTools(d);
  const out = await delegate!.fn({ agent: "rev", task: "revise" });
  expect(out).toContain("ok=true");
  expect(out).toContain('{"verdict":"falha","score":0}');
  expect((await eventKinds(d.log)).filter((k) => k === "structured_nudge")).toHaveLength(1);
  // o nudge nomeia o campo inválido e continua a mesma conversa
  const last = seen[1]!.at(-1)!;
  expect(String(last.content)).toContain("$.verdict");
  expect(seen[1]!.length).toBeGreaterThan(seen[0]!.length);
});

test("Q34.1: segundo erro de schema NÃO gera novo nudge — falha explícita", async () => {
  const d = structuredDeps([completeCall("não é json"), completeCall('{"verdict":"ok"}')]);
  const [delegate] = subagentTools(d);
  const out = await delegate!.fn({ agent: "rev", task: "revise" });
  expect(out).toContain("ok=false");
  expect(out).toContain("output_schema");
  expect(out).toContain("$.score");
  expect((await eventKinds(d.log)).filter((k) => k === "structured_nudge")).toHaveLength(1);
});

test("Q34.1: saída em cerca ```json é aceita", async () => {
  const d = structuredDeps([completeCall('```json\n{"verdict":"ok","score":2}\n```')]);
  const [delegate] = subagentTools(d);
  const out = await delegate!.fn({ agent: "rev", task: "revise" });
  expect(out).toContain("ok=true");
  expect(out).toContain('{"verdict":"ok","score":2}');
});

test("Q34.1: perfil sem output_schema segue devolvendo texto livre", async () => {
  const [delegate] = subagentTools(deps());
  const out = await delegate!.fn({ agent: "researcher", task: "x" });
  expect(out).toContain("achei o arquivo X");
});
