// Auditoria de desfechos D1: o IMPLEMENT que bate no limite de exploração sem ter escrito nada
// ganha uma última chamada (`exploration_last_call`) antes de encerrar. 9 runs reais morreram
// assim entre 40 s e 5 min; as mesmas tarefas, relançadas no `--agentic`, concluíram.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import type { LLMReply, Message } from "../../src/kernel/llm.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";

function projeto(): string {
  const d = mkdtempSync(join(tmpdir(), "hx-lastcall-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  writeFileSync(
    join(d, ".ai", "agents", "main.md"),
    "---\nname: main\ndescription: d\ntools: write_file, read_file\n---\nprompt de main\n",
  );
  writeFileSync(
    join(d, "config.toml"),
    `[operations]\nbackend = "local"\n[models]\nmain = "fake/coder"\n[context]\nexploration_stop_after = 3\n[validation]\nreview_enabled = false\n[[validation.gates]]\nname = "testes"\ncmd = "test -f feito.txt"\n`,
  );
  return d;
}

const reply = (o: Partial<LLMReply>): LLMReply => ({
  content: null,
  toolCalls: [],
  raw: null,
  usage: { inputTokens: 10, outputTokens: 2, costUsd: 0 },
  provider: null,
  ...o,
});
let seq = 0;
const tool = (name: string, args: object) =>
  reply({ toolCalls: [{ id: `c${++seq}`, name, arguments: JSON.stringify(args) }] });
const read = () => tool("read_file", { path: "config.toml" });

class FakeLLM {
  defaultModel = "fake/coder";
  seen: Message[][] = [];
  constructor(private script: LLMReply[]) {}
  async complete(m: Message[]) {
    this.seen.push([...m]);
    const next = this.script.shift();
    if (!next) throw new Error("roteiro do LLM falso acabou");
    return next;
  }
}

async function rodar(script: LLMReply[]) {
  const dir = projeto();
  const orch = new Orchestrator(await loadConfig(dir), { echo: false });
  const llm = new FakeLLM(script);
  orch.llm = llm as never;
  orch.rebuildRegistry();
  const s = await orch.run("crie feito.txt");
  const events = readFileSync(join(s.runDir, "events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as Record<string, unknown>);
  return { s, events, llm };
}

test("D1: IMPLEMENT no limite sem escrita ganha a última chamada; escrever nela salva a fase", async () => {
  const { s, events, llm } = await rodar([
    read(),
    read(),
    read(),
    tool("write_file", { path: "feito.txt", content: "ok" }),
    reply({ content: "feito" }),
  ]);
  expect(s.outcome).toBe("completed");
  expect(events.filter((e) => e.kind === "exploration_last_call")).toEqual([
    expect.objectContaining({ agent: "main", reads: 3 }),
  ]);
  expect(events.some((e) => e.kind === "exploration_limit")).toBe(false);
  const asked = llm.seen[3]?.some((m) => String(m.content).startsWith("[exploration] Last call"));
  expect(asked).toBe(true);
});

test("D1: a última chamada que não escreve mantém o desfecho de hoje (halted_no_progress)", async () => {
  const { s, events } = await rodar([read(), read(), read(), read()]);
  expect(s.outcome).toBe("halted_no_progress");
  expect(events.filter((e) => e.kind === "exploration_last_call")).toHaveLength(1);
  expect(events.filter((e) => e.kind === "exploration_limit")).toHaveLength(1);
  expect(events.some((e) => e.kind === "validation")).toBe(false);
});
