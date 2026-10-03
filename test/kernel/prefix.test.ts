import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Spend, defaultBudget } from "../../src/kernel/budget.ts";
import { EventLog } from "../../src/kernel/events.ts";
import type { LLMReply, Message } from "../../src/kernel/llm.ts";
import { AgentLoop } from "../../src/kernel/loop.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";

const reply = (o: Partial<LLMReply>): LLMReply => ({
  content: null,
  toolCalls: [],
  raw: null,
  usage: { inputTokens: 10, outputTokens: 2, costUsd: 0 },
  provider: null,
  ...o,
});

test("Q12.2: sem compactação, mensagens da iteração i são prefixo byte a byte das de i+1", async () => {
  const seen: string[][] = [];
  const script = [
    reply({ toolCalls: [{ id: "a", name: "noop", arguments: "{}" }] }),
    reply({ content: "pensando", toolCalls: [{ id: "b", name: "noop", arguments: '{"x":1}' }] }),
    reply({ toolCalls: [{ id: "c", name: "noop", arguments: "{}" }] }),
    reply({ content: "pronto" }),
  ];
  const llm = {
    async complete(messages: Message[]) {
      seen.push(messages.map((m) => JSON.stringify(m)));
      const next = script.shift();
      if (!next) throw new Error("roteiro esgotado");
      return next;
    },
  };
  const reg = new ToolRegistry();
  reg.add({
    name: "noop",
    description: "d",
    parameters: { type: "object", properties: {} },
    fn: () => "ok",
  });
  const steer = ["mais uma coisa"];
  const loop = new AgentLoop(
    llm,
    new EventLog(mkdtempSync(join(tmpdir(), "hx-")), { echo: false }),
    new Spend(),
    defaultBudget(),
    { steering: { drain: () => steer.splice(0) } },
  );
  const profile = {
    name: "t",
    description: "d",
    model: null,
    tools: [],
    systemPrompt: "s",
    maxIterations: 10,
    runtime: "model",
    eagerSkills: [],
  };
  const r = await loop.run(profile, reg, "faça");
  expect(r.ok).toBe(true);
  expect(seen.length).toBe(4);
  for (let i = 0; i + 1 < seen.length; i++) {
    const cur = seen[i] ?? [];
    const next = seen[i + 1] ?? [];
    expect(next.length).toBeGreaterThan(cur.length);
    expect(next.slice(0, cur.length)).toEqual(cur);
  }
  // snapshot da última conversa: o prefixo inteiro, byte a byte
  expect(seen.at(-1)).toMatchSnapshot();
});
