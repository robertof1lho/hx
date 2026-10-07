// SPEC-0013 Q42: invariante compactação × wiki. O briefing da wiki (`<wiki>…</wiki>`) entra
// no extraContext, que o AgentLoop prefixa à tarefa em messages[1] (`loop.ts:178`). Nem a
// compactação nem a microcompactação podem tocar essa mensagem.
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Spend } from "../../src/kernel/budget.ts";
import {
  type CompactionConfig,
  DEFAULT_COMPACTION,
  compact,
  microcompact,
} from "../../src/kernel/compaction.ts";
import { EventLog } from "../../src/kernel/events.ts";
import type { LLMReply, Message } from "../../src/kernel/llm.ts";

const cfg: CompactionConfig = { ...DEFAULT_COMPACTION, keepLastTurns: 2 };

const WIKI_TASK =
  "<project_instructions>regras</project_instructions>\n\n<wiki>\n- ADR-0019 · LLM wiki\n</wiki>\n\nimplemente X";

function history(turns: number): Message[] {
  const out: Message[] = [
    { role: "system", content: "sistema" },
    { role: "user", content: WIKI_TASK },
  ];
  for (let i = 0; i < turns; i++) {
    out.push({
      role: "assistant",
      content: null,
      tool_calls: [{ id: `c${i}`, type: "function", function: { name: "grep", arguments: "{}" } }],
    });
    out.push({ role: "tool", tool_call_id: `c${i}`, name: "grep", content: `<wiki>falso ${i}` });
  }
  return out;
}

const summarizer = {
  async complete(): Promise<LLMReply> {
    return {
      content: "resumo",
      toolCalls: [],
      raw: null,
      usage: { inputTokens: 10, outputTokens: 5, costUsd: 0 },
      provider: null,
    };
  },
};

test("Q42.1 compact() mantém messages[1] com o bloco <wiki> byte a byte", async () => {
  const log = new EventLog(mkdtempSync(join(tmpdir(), "hx-q42-")));
  const out = await compact(history(8), summarizer, new Spend(), cfg, log, null);
  expect(out.length).toBeLessThan(history(8).length);
  expect(out[1]).toEqual({ role: "user", content: WIKI_TASK });
});

test("Q42.2 microcompact() mantém messages[1] com o bloco <wiki> byte a byte", () => {
  const out = microcompact(history(8), cfg);
  expect(out).not.toBe(history(8));
  expect(out.some((m) => m.content === cfg.microPlaceholder)).toBe(true);
  expect(out[1]).toEqual({ role: "user", content: WIKI_TASK });
});

test("Q42.3 compactação seguida de microcompactação ainda preserva o <wiki>", async () => {
  const log = new EventLog(mkdtempSync(join(tmpdir(), "hx-q42-")));
  const first = await compact(history(10), summarizer, new Spend(), cfg, log, null);
  const grown = [...first, ...history(6).slice(2)];
  const second = microcompact(grown, cfg);
  expect(second[1]?.content).toBe(WIKI_TASK);
});

test("Q42.4 compact() e microcompact() não alteram messages[0..1] (system + briefing)", async () => {
  const log = new EventLog(mkdtempSync(join(tmpdir(), "hx-q42-")));
  const input = history(8);
  const head = structuredClone(input.slice(0, 2));
  const compacted = await compact(input, summarizer, new Spend(), cfg, log, null);
  const micro = microcompact(input, cfg);
  expect(compacted.slice(0, 2)).toEqual(head);
  expect(micro.slice(0, 2)).toEqual(head);
  expect(compacted[0]).toBe(input[0]);
  expect(micro[0]).toBe(input[0]);
  expect(input.slice(0, 2)).toEqual(head);
});
