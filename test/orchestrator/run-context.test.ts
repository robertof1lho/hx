// .ai/PROMPTING.md "Run context": a 1ª mensagem de usuário de cada agente que o orquestrador
// inicia traz o `<run_context>` montado da config real (portões e allowlist literais).
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import type { LLMReply, Message } from "../../src/kernel/llm.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";

function projeto(): string {
  const d = mkdtempSync(join(tmpdir(), "hx-runctx-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  writeFileSync(
    join(d, ".ai", "agents", "main.md"),
    "---\nname: main\ndescription: d\ntools: write_file, read_file, run_command\n---\nprompt de main\n",
  );
  writeFileSync(
    join(d, ".ai", "agents", "reviewer.md"),
    "---\nname: reviewer\ndescription: d\ntools: read_file\n---\nprompt de reviewer\n",
  );
  writeFileSync(
    join(d, ".ai", "agents", "manager.md"),
    "---\nname: manager\ndescription: d\ntools: read_file, delegate, spawn_team\n---\nprompt de manager\n",
  );
  writeFileSync(
    join(d, ".ai", "agents", "researcher.md"),
    "---\nname: researcher\ndescription: pesquisa\ntools: read_file\n---\nprompt de researcher\n",
  );
  writeFileSync(
    join(d, "config.toml"),
    [
      "[operations]",
      'backend = "local"',
      "[models]",
      'main = "fake/coder"',
      'reviewer = "fake/reviewer"',
      "[budget]",
      "max_correction_loops = 2",
      "[tools]",
      'allow_commands = ["bun test", "git status"]',
      "[validation]",
      "review_enabled = true",
      "[[validation.gates]]",
      'name = "testes"',
      'cmd = "test -f feito.txt"',
      "",
    ].join("\n"),
  );
  return d;
}

const reply = (o: Partial<LLMReply>): LLMReply => ({
  content: null,
  toolCalls: [],
  raw: null,
  usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.0001 },
  provider: null,
  ...o,
});

/** LLM falso que guarda a 1ª mensagem de usuário de cada conversa nova. */
class FakeLLM {
  defaultModel = "fake/coder";
  firstUser: string[] = [];
  constructor(private script: LLMReply[]) {}
  async complete(messages: Message[]) {
    const users = messages.filter((m) => m.role === "user");
    if (messages.filter((m) => m.role === "assistant").length === 0 && users.length >= 1) {
      this.firstUser.push(String(users[0]?.content ?? ""));
    }
    return this.script.shift() ?? reply({ content: "fim" });
  }
}

async function orchWith(dir: string, fake: FakeLLM): Promise<Orchestrator> {
  const cfg = await loadConfig(dir);
  const orch = new Orchestrator(cfg, { echo: false });
  orch.llm = fake as never;
  orch.rebuildRegistry();
  return orch;
}

const write = (id: string, path: string) => ({
  id,
  name: "write_file",
  arguments: JSON.stringify({ path, content: "x" }),
});

test("implement: IMPLEMENT, CORRECT e REVIEW recebem <run_context> com portões e allowlist literais", async () => {
  const dir = projeto();
  const fake = new FakeLLM([
    reply({ toolCalls: [write("1", "errado.txt")] }),
    reply({ content: "implementei" }),
    reply({ toolCalls: [write("2", "feito.txt")] }),
    reply({ content: "corrigi" }),
    reply({ content: "APPROVED\nok" }),
  ]);
  const orch = await orchWith(dir, fake);
  const s = await orch.run("crie feito.txt");
  expect(s.outcome).toBe("completed");
  const [implement, correct, review] = fake.firstUser;

  for (const msg of [implement, correct, review]) {
    expect(msg).toContain("<run_context>");
    expect(msg).toContain("workflow: implement");
    expect(msg).toContain("<validation_gates>\n- testes: test -f feito.txt\n</validation_gates>");
    expect(msg).toContain("- backend: local — no sandbox");
  }
  expect(implement).toContain("phase: IMPLEMENT — ");
  expect(implement).toContain("- bun test\n- git status");
  // ADR-0033 (X4): o `main` desta fixture não tem `skill_open`, então não recebe catálogo
  expect(implement).not.toContain("<available_skills>");
  expect(implement).toContain("<task>\ncrie feito.txt\n</task>");
  expect(implement).not.toContain("<handoff>");

  expect(correct).toContain("phase: CORRECT — ");
  expect(correct).toContain("<handoff>");
  expect(correct).toContain("- IMPLEMENT: ok (completed)");
  expect(correct).toContain("Gate 'testes' failed");
  expect(correct).toContain("<task>\ncrie feito.txt\n</task>");

  expect(review).toContain("phase: REVIEW — ");
  expect(review).toContain("commands: none (this agent has no run_command tool)");
  expect(review).toContain("exactly APPROVED or REJECTED");
});

test("agentic: o gerente e o filho do delegate recebem <run_context>; o filho cita o pai", async () => {
  const dir = projeto();
  const fake = new FakeLLM([
    reply({
      toolCalls: [
        {
          id: "d1",
          name: "delegate",
          arguments: JSON.stringify({ agent: "researcher", task: "ache o loop" }),
        },
      ],
    }),
    reply({ content: "achei em src/loop.ts:1" }),
    reply({ content: "pronto" }),
  ]);
  const orch = await orchWith(dir, fake);
  const s = await orch.runAgentic("investigue");
  expect(s.outcome).toBe("completed");
  const [manager, child] = fake.firstUser;
  expect(manager).toContain("workflow: agentic");
  expect(manager).toContain("phase: RUN — ");
  expect(manager).toContain("<task>\ninvestigue\n</task>");
  expect(child).toContain("<run_context>");
  expect(child).toContain("subagent that manager started with delegate");
  expect(child).toContain("<task>\nache o loop\n</task>");
});

test("agentic: filhos do spawn_team recebem <run_context> de membro de time", async () => {
  const dir = projeto();
  const fake = new FakeLLM([
    reply({
      toolCalls: [
        {
          id: "t1",
          name: "spawn_team",
          arguments: JSON.stringify({
            assignments: JSON.stringify([{ agent: "researcher", task: "leia A" }]),
          }),
        },
      ],
    }),
    reply({ content: "A lido" }),
    reply({ content: "pronto" }),
  ]);
  const orch = await orchWith(dir, fake);
  const s = await orch.runAgentic("divida");
  expect(s.outcome).toBe("completed");
  const child = fake.firstUser[1] ?? "";
  expect(child).toContain("<run_context>");
  expect(child).toContain("one member of a team that manager started with spawn_team");
  expect(child).toContain("<task>\nleia A\n</task>");
});

test("ADR-0033 (X2): cada agente do workflow vê o catálogo do seu perfil (`skills:`)", async () => {
  const dir = projeto();
  writeFileSync(
    join(dir, ".ai", "agents", "main.md"),
    "---\nname: main\ndescription: d\ntools: write_file, read_file, skill_open\nskills: minha, op\n---\nprompt de main\n",
  );
  const skill = (name: string, extra = "") => {
    mkdirSync(join(dir, ".ai", "skills", name), { recursive: true });
    writeFileSync(
      join(dir, ".ai", "skills", name, "SKILL.md"),
      `---\nname: ${name}\ndescription: Use when ${name}.\n${extra}---\ncorpo\n`,
    );
  };
  skill("minha");
  skill("outra");
  skill("op", "audience: operator\n");
  const fake = new FakeLLM([
    reply({ toolCalls: [write("1", "feito.txt")] }),
    reply({ content: "implementei" }),
    reply({ content: "APPROVED\nok" }),
  ]);
  const orch = await orchWith(dir, fake);
  const s = await orch.run("crie feito.txt");
  expect(s.outcome).toBe("completed");
  const implement = fake.firstUser[0] ?? "";
  const bloco = implement.slice(
    implement.indexOf("<available_skills>"),
    implement.indexOf("</available_skills>"),
  );
  expect(bloco).toBe("<available_skills>\n- minha: Use when minha.\n- op: Use when op.\n");
});

test("ADR-0033: sem `skills:`, o catálogo do perfil deixa de fora as skills de operador", async () => {
  const dir = projeto();
  writeFileSync(
    join(dir, ".ai", "agents", "manager.md"),
    "---\nname: manager\ndescription: d\ntools: read_file, skill_open\n---\nprompt de manager\n",
  );
  for (const [name, extra] of [
    ["minha", ""],
    ["op", "audience: operator\n"],
  ]) {
    mkdirSync(join(dir, ".ai", "skills", name ?? ""), { recursive: true });
    writeFileSync(
      join(dir, ".ai", "skills", name ?? "", "SKILL.md"),
      `---\nname: ${name}\ndescription: Use when ${name}.\n${extra}---\ncorpo\n`,
    );
  }
  const fake = new FakeLLM([reply({ content: "pronto" })]);
  const orch = await orchWith(dir, fake);
  await orch.runAgentic("olhe");
  const manager = fake.firstUser[0] ?? "";
  expect(manager).toContain("- minha: Use when minha.");
  expect(manager).not.toContain("- op:");
});

test("P2 (C4): filho só leitura do delegate não vê git commit nem portão que não roda", async () => {
  const dir = projeto();
  writeFileSync(
    join(dir, ".ai", "agents", "reader.md"),
    "---\nname: reader\ndescription: leitor\ntools: read_file, run_command\n---\nprompt de reader\n",
  );
  writeFileSync(
    join(dir, "config.toml"),
    [
      "[operations]",
      'backend = "local"',
      "[tools]",
      'allow_commands = ["bun test", "git status", "git commit"]',
      "[[validation.gates]]",
      'name = "testes"',
      'cmd = "test -f feito.txt"',
      "",
    ].join("\n"),
  );
  const fake = new FakeLLM([
    reply({
      toolCalls: [
        {
          id: "d1",
          name: "delegate",
          arguments: JSON.stringify({ agent: "reader", task: "ache o loop" }),
        },
      ],
    }),
    reply({ content: "DONE\nsrc/loop.ts:1" }),
    reply({ content: "pronto" }),
  ]);
  const orch = await orchWith(dir, fake);
  const s = await orch.runAgentic("investigue");
  expect(s.outcome).toBe("completed");
  const [, child] = fake.firstUser;
  expect(child).toContain("subagent that manager started with delegate");
  expect(child).toContain("- bun test");
  expect(child).not.toContain("git commit");
  expect(child).not.toContain("<validation_gates>\n");
  expect(child).toContain("- backend: local");
});

test("P2 (C1): rename em muitos arquivos → IMPLEMENT nomeia refatoracao-ampla e o main recebe o corpo", async () => {
  const dir = projeto();
  mkdirSync(join(dir, ".ai", "skills", "refatoracao-ampla"), { recursive: true });
  writeFileSync(
    join(dir, ".ai", "skills", "refatoracao-ampla", "SKILL.md"),
    "---\nname: refatoracao-ampla\ndescription: rename across files\n---\nCORPO-DA-REFATORACAO\n",
  );
  const fake = new FakeLLM([
    reply({ toolCalls: [write("1", "feito.txt")] }),
    reply({ content: "feito" }),
    reply({ content: "APPROVED\nok" }),
  ]);
  const orch = await orchWith(dir, fake);
  await orch.run("Rename feito to pronto across all files");
  const main = fake.firstUser[0] ?? "";
  expect(main).toContain('- Before editing, call skill_open("refatoracao-ampla") and follow it:');
  // o main não tem skill_open: o corpo vem junto da instrução
  expect(main).toContain('<skill name="refatoracao-ampla">\nCORPO-DA-REFATORACAO\n</skill>');

  const plain = new FakeLLM([
    reply({ toolCalls: [write("1", "feito.txt")] }),
    reply({ content: "feito" }),
    reply({ content: "APPROVED\nok" }),
  ]);
  const orch2 = await orchWith(projeto(), plain);
  await orch2.run("crie feito.txt");
  expect(plain.firstUser[0] ?? "").not.toContain("skill_open(");
});
