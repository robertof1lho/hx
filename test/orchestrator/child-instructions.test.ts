// K5: filho de delegate/spawn_team que edita arquivos recebe o `<project_instructions>` (AGENTS.md)
// antes do `<run_context>`; quem só lê e relata, não. Nem o catálogo da wiki nem o CONTEXT.md vão
// ao filho. Orquestrador real (fiação de `tool-wiring.ts`), LLM falso que guarda a 1ª mensagem.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import { type LLMReply, type Message, contentText } from "../../src/kernel/llm.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";

const EMPTY_HOME = mkdtempSync(join(tmpdir(), "hx-home-empty-"));
const PREV_HOME = process.env.HX_HOME;
beforeAll(() => {
  process.env.HX_HOME = EMPTY_HOME;
});
afterAll(() => {
  // biome-ignore lint/performance/noDelete: remover a env var, não vazá-la como "undefined"
  if (PREV_HOME === undefined) delete process.env.HX_HOME;
  else process.env.HX_HOME = PREV_HOME;
});

class FakeLLM {
  defaultModel = "fake/m";
  firsts: string[] = [];
  async complete(m: Message[]): Promise<LLMReply> {
    this.firsts.push(m[1] ? contentText(m[1].content) : "");
    return {
      content: "DONE\nfeito",
      toolCalls: [],
      raw: null,
      usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 },
      provider: null,
    };
  }
}

async function orch(): Promise<{ o: Orchestrator; fake: FakeLLM }> {
  const d = mkdtempSync(join(tmpdir(), "hx-child-inst-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  const agent = (name: string, tools: string) =>
    writeFileSync(
      join(d, ".ai", "agents", `${name}.md`),
      `---\nname: ${name}\ndescription: d\ntools: ${tools}\n---\nprompt de ${name}\n`,
    );
  agent("main", "read_file, delegate, spawn_team");
  agent("implementer", "read_file, write_file, edit_file");
  agent("reader", "read_file, list_dir");
  writeFileSync(join(d, "AGENTS.md"), "# Regras do projeto\nuse tabs\n");
  writeFileSync(join(d, ".ai", "CONTEXT.md"), "# Glossário\nfoo: bar\n");
  writeFileSync(join(d, "config.toml"), '[operations]\nbackend = "local"\n');
  const o = new Orchestrator(await loadConfig(d), { echo: false });
  const fake = new FakeLLM();
  o.llm = fake as never;
  o.rebuildRegistry();
  return { o, fake };
}

test("K5: delegate ao implementer leva o AGENTS.md antes do <run_context>; ao reader, não", async () => {
  const { o, fake } = await orch();
  await o.registry.call("delegate", { agent: "implementer", task: "mude a.ts" });
  await o.registry.call("delegate", { agent: "reader", task: "ache a.ts" });
  const [impl, reader] = fake.firsts;
  expect(impl?.startsWith("<project_instructions>\n# Regras do projeto\nuse tabs")).toBe(true);
  expect(impl?.indexOf("<project_instructions>")).toBeLessThan(impl?.indexOf("<run_context>") ?? 0);
  expect(impl).toContain("<task>");
  expect(impl).not.toContain("<project_context>");
  expect(impl).not.toContain("<wiki>");
  expect(reader).not.toContain("<project_instructions>");
  expect(reader).toContain("<run_context>");
});

test("K5: spawn_team também entrega as instruções só a quem edita", async () => {
  const { o, fake } = await orch();
  await o.registry.call("spawn_team", {
    assignments: JSON.stringify([
      { agent: "implementer", task: "mude a.ts" },
      { agent: "reader", task: "ache a.ts" },
    ]),
  });
  const impl = fake.firsts.find((f) => f.includes("mude a.ts")) ?? "";
  const reader = fake.firsts.find((f) => f.includes("ache a.ts")) ?? "";
  expect(impl.startsWith("<project_instructions>")).toBe(true);
  expect(reader).not.toContain("<project_instructions>");
});
