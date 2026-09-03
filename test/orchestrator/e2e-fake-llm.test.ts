import { expect, test } from "bun:test";
// paridade: reference/tests/test_end_to_end_fake_llm.py
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config.ts";
import type { LLMReply, Message } from "../../src/kernel/llm.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";

function projeto(): string {
  const d = mkdtempSync(join(tmpdir(), "hx-e2e-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  for (const [name, tools] of [
    ["main", "write_file, read_file"],
    ["reviewer", "read_file"],
  ] as const) {
    writeFileSync(
      join(d, ".ai", "agents", `${name}.md`),
      `---\nname: ${name}\ndescription: d\ntools: ${tools}\n---\nprompt de ${name}\n`,
    );
  }
  writeFileSync(
    join(d, "config.toml"),
    '[models]\nmain = "fake/coder"\nreviewer = "fake/reviewer"\n' +
      "[budget]\nmax_correction_loops = 2\n" +
      "[validation]\nreview_enabled = true\n" +
      '[[validation.gates]]\nname = "testes"\ncmd = "test -f feito.txt"\n',
  );
  return d;
}

const reply = (o: Partial<LLMReply>): LLMReply => ({
  content: null,
  toolCalls: [],
  raw: null,
  usage: { inputTokens: 1000, outputTokens: 200, costUsd: 0.001 },
  provider: null,
  ...o,
});
const tc = (id: string, name: string, args: object) => ({
  id,
  name,
  arguments: JSON.stringify(args),
});

class FakeLLM {
  modelsUsed: string[] = [];
  defaultModel = "fake/coder";
  constructor(private script: LLMReply[]) {}
  async complete(_m: Message[], _t: unknown, model: string | null) {
    this.modelsUsed.push(model ?? this.defaultModel);
    return this.script.shift()!;
  }
}

test("ciclo completo: implementa, falha o portão, corrige, é aprovado (A1,A3,A7)", async () => {
  const dir = projeto();
  const fake = new FakeLLM([
    reply({ toolCalls: [tc("1", "write_file", { path: "errado.txt", content: "x" })] }),
    reply({ content: "implementei" }),
    reply({ toolCalls: [tc("2", "write_file", { path: "feito.txt", content: "ok" })] }),
    reply({ content: "corrigido" }),
    reply({ content: "APROVADO\nnada a apontar" }),
  ]);
  const orch = new Orchestrator(await loadConfig(dir), { echo: false });
  orch.llm = fake as never;
  orch.rebuildRegistry();
  const s = await orch.run("crie feito.txt");
  expect(s.outcome).toBe("completed");
  expect(s.correctionLoops).toBe(1);
  expect(fake.modelsUsed).toContain("fake/reviewer");
  expect(fake.modelsUsed).toContain("fake/coder");
});

test("orçamento estoura e a execução para sem gastar mais (A4)", async () => {
  const dir = projeto();
  const fake = new FakeLLM(
    Array.from({ length: 50 }, (_, i) =>
      reply({ toolCalls: [tc(String(i), "read_file", { path: "config.toml" })] }),
    ),
  );
  const cfg = await loadConfig(dir);
  (cfg.budget as { maxUsd: number }).maxUsd = 0.0035;
  const orch = new Orchestrator(cfg, { echo: false });
  orch.llm = fake as never;
  orch.rebuildRegistry();
  const s = await orch.run("loop infinito");
  expect(s.outcome).toBe("halted_budget");
  expect(s.spend.llmCalls as number).toBeLessThanOrEqual(5);
});
