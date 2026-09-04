import { expect, test } from "bun:test";
// paridade: reference/tests/test_run_agentic.py
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config.ts";
import type { LLMReply, Message } from "../../src/kernel/llm.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";

function projetoManager(): string {
  const d = mkdtempSync(join(tmpdir(), "hx-ag-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  writeFileSync(
    join(d, ".ai", "agents", "manager.md"),
    "---\nname: manager\ndescription: gerente\ntools: read_file\n---\nvocê é o gerente\n",
  );
  writeFileSync(
    join(d, "config.toml"),
    '[models]\nmain = "fake/m"\n[budget_agentic]\nmax_llm_calls = 3\n',
  );
  return d;
}
class FakeLLM {
  defaultModel = "fake/m";
  constructor(private script: LLMReply[]) {}
  async complete(_m: Message[]) {
    return this.script.shift()!;
  }
}
const reply = (o: Partial<LLMReply>): LLMReply => ({
  content: null,
  toolCalls: [],
  raw: null,
  usage: { inputTokens: 10, outputTokens: 2, costUsd: 0 },
  provider: null,
  ...o,
});

test("runAgentic roda o manager num loop só e escreve report.json", async () => {
  const dir = projetoManager();
  const orch = await Orchestrator.create(await loadConfig(dir), { echo: false });
  orch.llm = new FakeLLM([reply({ content: "entreguei" })]) as never;
  orch.rebuildRegistry();
  const s = await orch.runAgentic("faça X");
  expect(s.outcome).toBe("completed");
  expect(s.managerIterations).toBe(1);
  const report = JSON.parse(readFileSync(join(s.runDir, "report.json"), "utf8"));
  expect(report.outcome).toBe("completed");
});

test("runAgentic: manager ausente → erro claro", async () => {
  const d = mkdtempSync(join(tmpdir(), "hx-ag2-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  writeFileSync(join(d, "config.toml"), '[models]\nmain = "m"\n');
  const orch = await Orchestrator.create(await loadConfig(d), { echo: false });
  await expect(orch.runAgentic("x")).rejects.toThrow(/perfil 'manager' não encontrado/);
});
