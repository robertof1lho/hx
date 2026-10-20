import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Spend, defaultBudget } from "../../src/kernel/budget.ts";
import { DEFAULT_COMPACTION } from "../../src/kernel/compaction.ts";
import { EventLog } from "../../src/kernel/events.ts";
import type { LLMReply } from "../../src/kernel/llm.ts";
import { AgentLoop } from "../../src/kernel/loop.ts";
import { contextWindowsOf } from "../../src/kernel/models.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";

const profile = {
  name: "t",
  description: "d",
  model: "m-catalogado",
  tools: [],
  systemPrompt: "s",
  maxIterations: 3,
  runtime: "model",
  eagerSkills: [],
};

async function llmCall(
  opts: ConstructorParameters<typeof AgentLoop>[4],
  servedModel?: string,
): Promise<Record<string, unknown>> {
  const seen: Record<string, unknown>[] = [];
  const reply: LLMReply = {
    content: "pronto",
    toolCalls: [],
    raw: null,
    usage: { inputTokens: 1000, outputTokens: 2, costUsd: 0 },
    provider: null,
    ...(servedModel ? { model: servedModel } : {}),
  };
  const llm = { complete: async () => reply };
  const log = new EventLog(mkdtempSync(join(tmpdir(), "hx-")), {
    echo: false,
    subscribers: [(e) => seen.push(e)],
  });
  await new AgentLoop(llm, log, new Spend(), defaultBudget(), opts).run(
    profile,
    new ToolRegistry(),
    "faça",
  );
  const ev = seen.find((e) => e.kind === "llm_call");
  if (!ev) throw new Error("sem llm_call");
  return ev;
}

test("llm_call leva o teto da compactação e a janela do modelo do catálogo", async () => {
  const ev = await llmCall({
    compaction: { ...DEFAULT_COMPACTION, thresholdTokens: 150_000 },
    contextWindows: { "m-catalogado": 400_000 },
  });
  expect(ev.compactAtTokens).toBe(150_000);
  expect(ev.contextWindow).toBe(400_000);
});

test("llm_call omite compactAtTokens com a compactação desligada e contextWindow fora do catálogo", async () => {
  const ev = await llmCall({
    compaction: { ...DEFAULT_COMPACTION, enabled: false },
    contextWindows: { outro: 400_000 },
  });
  expect("compactAtTokens" in ev).toBe(false);
  expect("contextWindow" in ev).toBe(false);
});

test("a janela segue o modelo que respondeu (fallback), não o pedido", async () => {
  const ev = await llmCall(
    { contextWindows: { "m-catalogado": 400_000, reserva: 128_000 } },
    "reserva",
  );
  expect(ev.contextWindow).toBe(128_000);
  expect(ev.compactAtTokens).toBe(DEFAULT_COMPACTION.thresholdTokens);
});

test("contextWindowsOf só mantém modelos com context_window declarado", () => {
  expect(contextWindowsOf({ a: { contextWindow: 200_000 }, b: {} })).toEqual({ a: 200_000 });
});
