// SPEC-0013 Q36: fase PLAN por capacidade, de ponta a ponta com LLM falso — o planner só
// escreve `.ai/runs/<id>/plan.md`, num tier próprio, e o implementador recebe o plano.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import type { LLMReply, Message } from "../../src/kernel/llm.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";

function projeto(models: string): string {
  const d = mkdtempSync(join(tmpdir(), "hx-plan-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  const perfil = (name: string, tools: string, extra = "") =>
    writeFileSync(
      join(d, ".ai", "agents", `${name}.md`),
      `---\nname: ${name}\ndescription: d\ntools: ${tools}\n${extra}---\nprompt de ${name}\n`,
    );
  perfil("main", "write_file, read_file");
  perfil("reviewer", "read_file");
  // O perfil lista run_command de propósito: o confinamento vale mesmo assim.
  perfil("planner", "read_file, write_file, run_command", "model: fake/planner-profile\n");
  writeFileSync(
    join(d, "config.toml"),
    `[operations]\nbackend = "local"\n[models]\n${models}\n[validation]\nreview_enabled = true\n[[validation.gates]]\nname = "testes"\ncmd = "test -f feito.txt"\n`,
  );
  return d;
}

const reply = (o: Partial<LLMReply>): LLMReply => ({
  content: null,
  toolCalls: [],
  raw: null,
  usage: { inputTokens: 100, outputTokens: 20, costUsd: 0.0001 },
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
  seen: Message[][] = [];
  script: LLMReply[] = [];
  async complete(m: Message[], _t: unknown, model: string | null) {
    this.modelsUsed.push(model ?? "default");
    this.seen.push([...m]);
    return this.script.shift() ?? reply({ content: "fim" });
  }
}

async function orchWith(dir: string, fake: FakeLLM): Promise<Orchestrator> {
  const orch = new Orchestrator(await loadConfig(dir), { echo: false });
  orch.llm = fake as never;
  orch.rebuildRegistry();
  return orch;
}

const text = (m: Message[]): string => JSON.stringify(m);

test("Q36.1 (e2e): PLAN escreve só .ai/runs/<id>/plan.md; fora dele BLOCKED; o main recebe o plano", async () => {
  const dir = projeto('main = "fake/coder"\nreviewer = "fake/reviewer"\nplanner = "fake/planner"');
  const fake = new FakeLLM();
  const orch = await orchWith(dir, fake);
  const plan = `.ai/runs/${orch.runId}/plan.md`;
  fake.script = [
    // PLAN
    reply({ toolCalls: [tc("1", "write_file", { path: "feito.txt", content: "x" })] }),
    reply({ toolCalls: [tc("2", "run_command", { command: "touch feito.txt" })] }),
    reply({ toolCalls: [tc("3", "write_file", { path: plan, content: "1. criar feito.txt\n" })] }),
    reply({ content: "plano escrito" }),
    // IMPLEMENT
    reply({ toolCalls: [tc("4", "write_file", { path: "feito.txt", content: "ok" })] }),
    reply({ content: "implementei" }),
    // REVIEW
    reply({ content: "APPROVED\nok" }),
  ];
  const s = await orch.run("crie feito.txt", { plan: true });
  expect(s.outcome).toBe("completed");
  expect(s.phases).toEqual(["PLAN", "IMPLEMENT", "VALIDATE", "REVIEW"]);
  // Q36.2: o planner no tier próprio; o main e o revisor nos deles.
  expect(fake.modelsUsed.slice(0, 4)).toEqual(Array(4).fill("fake/planner"));
  expect(fake.modelsUsed[4]).not.toBe("fake/planner");
  expect(fake.modelsUsed).toContain("fake/reviewer");
  // As duas tentativas de escrever fora do plano voltaram BLOCKED e não chegaram ao disco
  // (o feito.txt que existe é o do IMPLEMENT).
  const planner = text(fake.seen[3] ?? []);
  expect(planner.match(/BLOCKED:/g)?.length).toBe(2);
  expect(readFileSync(join(dir, "feito.txt"), "utf8")).toBe("ok");
  expect(readFileSync(join(dir, plan), "utf8")).toBe("1. criar feito.txt\n");
  // O <run_context> do planner diz o que é gravável.
  expect(text(fake.seen[0] ?? [])).toContain(`writable: ${plan}`);
  // O implementador recebe o plano no contexto.
  expect(text(fake.seen[4] ?? [])).toContain("1. criar feito.txt");
});

test("Q36.2 (e2e): sem [models] planner, o planner usa o model: do próprio perfil", async () => {
  const dir = projeto('main = "fake/coder"\nreviewer = "fake/reviewer"');
  const fake = new FakeLLM();
  const orch = await orchWith(dir, fake);
  fake.script = [
    reply({ content: "1. plano só na resposta" }),
    reply({ toolCalls: [tc("1", "write_file", { path: "feito.txt", content: "ok" })] }),
    reply({ content: "implementei" }),
    reply({ content: "APPROVED\nok" }),
  ];
  const s = await orch.run("x", { plan: true });
  expect(s.outcome).toBe("completed");
  expect(fake.modelsUsed[0]).toBe("fake/planner-profile");
  expect(existsSync(join(dir, ".ai", "runs", orch.runId, "plan.md"))).toBe(true);
});

test("Q36 C3 (e2e): sem plan, o planner nunca roda e as fases são as de antes", async () => {
  const dir = projeto('main = "fake/coder"\nreviewer = "fake/reviewer"\nplanner = "fake/planner"');
  const fake = new FakeLLM();
  const orch = await orchWith(dir, fake);
  fake.script = [
    reply({ toolCalls: [tc("1", "write_file", { path: "feito.txt", content: "ok" })] }),
    reply({ content: "implementei" }),
    reply({ content: "APPROVED\nok" }),
  ];
  const s = await orch.run("x");
  expect(s.outcome).toBe("completed");
  expect(s.phases).toEqual(["IMPLEMENT", "VALIDATE", "REVIEW"]);
  expect(fake.modelsUsed).not.toContain("fake/planner");
  expect(existsSync(join(dir, ".ai", "runs", orch.runId, "plan.md"))).toBe(false);
});
