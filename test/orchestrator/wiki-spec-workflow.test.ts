// ADR-0020: workflow `spec`, o curador desenvolve uma SPEC de ponta a ponta, sem tocar em código.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import type { LLMReply, Message } from "../../src/kernel/llm.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";
import { type Fixture, healthy, makeFixture } from "../wiki/fixture.ts";

const reply = (o: Partial<LLMReply>): LLMReply => ({
  content: null,
  toolCalls: [],
  raw: null,
  usage: { inputTokens: 1000, outputTokens: 200, costUsd: 0.001 },
  provider: null,
  ...o,
});
const write = (id: string, path: string, content: string) => ({
  id,
  name: "write_file",
  arguments: JSON.stringify({ path, content }),
});

class FakeLLM {
  calls: { model: string; text: string }[] = [];
  constructor(private script: LLMReply[]) {}
  async complete(m: Message[], _t: unknown, model: string | null) {
    this.calls.push({ model: model ?? "fake/coder", text: JSON.stringify(m) });
    const next = this.script.shift();
    if (!next) {
      throw new Error(
        `roteiro esgotado na chamada ${this.calls.length} (${model}): ${JSON.stringify(m).slice(-300)}`,
      );
    }
    return next;
  }
  of(model: string): string[] {
    return this.calls.filter((c) => c.model === model).map((c) => c.text);
  }
}

const SPEC_OK = `# SPEC-0002 — Fluxo de revisão

- **Status:** proposta
- **Data:** 2026-10-03
- **Depende de:** ADR-0001
- **Fontes:**

## 1. Problema
O revisor aprova diffs sem ler a spec.

## 2. Decisões
D1. O harness passa a spec ao revisor, porque sem ela o critério não existe.

## 3. Critérios de aceite
| # | Critério | Como se verifica |
|---|---|---|
| F1 | O revisor recebe a spec | teste em test/orchestrator |

## 4. Fora de escopo
Revisão humana.

## 5. Riscos e perguntas abertas
Nenhuma.
`;
const SPEC_PATH = "docs/spec/SPEC-0002-fluxo-de-revisao.md";

describe("workflow spec (ADR-0020)", () => {
  let fx: Fixture;

  beforeEach(() => {
    fx = makeFixture();
    fx.write(
      ".ai/agents/curator.md",
      "---\nname: curator\ndescription: d\ntools: write_file, read_file\n---\nprompt do curador\n",
    );
    fx.write(
      ".ai/agents/main.md",
      "---\nname: main\ndescription: d\ntools: write_file\n---\nprompt de main\n",
    );
    fx.write(
      ".ai/agents/reviewer.md",
      "---\nname: reviewer\ndescription: d\ntools: read_file\n---\nprompt de reviewer\n",
    );
    healthy(fx);
    configure();
    Bun.spawnSync(["git", "init", "-q"], { cwd: fx.root });
    Bun.spawnSync(["git", "add", "-A"], { cwd: fx.root });
    Bun.spawnSync(
      ["git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "base"],
      {
        cwd: fx.root,
      },
    );
  });
  afterEach(() => fx.cleanup());

  function configure(extra = "", budget = "max_correction_loops = 2"): void {
    fx.write(
      "config.toml",
      `[operations]\nbackend = "local"\n[models]\nmain = "fake/coder"\nreviewer = "fake/reviewer"\n[budget]\n${budget}\n[validation]\nreview_enabled = true\n${extra}`,
    );
  }

  async function orch(fake: FakeLLM): Promise<Orchestrator> {
    const o = new Orchestrator(await loadConfig(fx.root), { echo: false });
    o.llm = fake as never;
    o.rebuildRegistry();
    return o;
  }

  const run = (o: Orchestrator, task = "especifique o fluxo de revisão") =>
    o.run(task, { workflow: "spec" });

  test("caminho feliz: curador escreve, o harness valida e o revisor aprova", async () => {
    const fake = new FakeLLM([
      reply({ toolCalls: [write("1", SPEC_PATH, SPEC_OK)] }),
      reply({ content: "spec escrita" }),
      reply({ content: "APROVADO\nespecificação sólida" }),
    ]);
    const s = await run(await orch(fake));
    expect(s.outcome).toBe("completed");
    expect(s.correctionLoops).toBe(0);
    expect(s.validation).toContain("spec-completa=ok");
    // o curador (não o `main`) é quem trabalha, e vê o briefing da wiki
    expect(fake.of("fake/coder")[0]).toContain("prompt do curador");
    expect(fake.of("fake/coder")[0]).toContain("<wiki>");
    // o revisor recebe a orientação de revisar uma SPEC, não código
    expect(fake.of("fake/reviewer")[0]).toContain("SPEC-0002");
    expect(fake.of("fake/reviewer")[0]).toContain("Como se verifica");
    expect(readFileSync(join(fx.root, "docs/log.md"), "utf-8")).toMatch(
      /edit \| run .* atualizou docs\/spec\/SPEC-0002-fluxo-de-revisao\.md/,
    );
    expect(readFileSync(join(fx.root, "docs/index.md"), "utf-8")).toContain("SPEC-0002");
  });

  test("spec incompleta reprova com a lista de pendências e o curador corrige", async () => {
    const incompleta = SPEC_OK.replace(
      "| F1 | O revisor recebe a spec | teste em test/orchestrator |",
      "| F1 | O revisor recebe a spec |  |",
    );
    const fake = new FakeLLM([
      reply({ toolCalls: [write("1", SPEC_PATH, incompleta)] }),
      reply({ content: "pronto" }),
      reply({ toolCalls: [write("2", SPEC_PATH, SPEC_OK)] }),
      reply({ content: "completei" }),
      reply({ content: "APROVADO\nok" }),
    ]);
    const s = await run(await orch(fake));
    expect(s.outcome).toBe("completed");
    expect(s.correctionLoops).toBe(1);
    const correction = fake.of("fake/coder").find((t) => t.includes("is incomplete")) ?? "";
    expect(correction).toContain("sem 'Como se verifica'");
  });

  test("escopo: curador que altera código fora de docs/ é reprovado", async () => {
    configure("", "max_correction_loops = 1\nmax_model_escalations = 0");
    const fake = new FakeLLM([
      reply({
        toolCalls: [write("1", SPEC_PATH, SPEC_OK), write("2", "src/oops.ts", "export {};\n")],
      }),
      reply({ content: "pronto" }),
      reply({ content: "não mexi em nada" }),
    ]);
    const s = await run(await orch(fake));
    expect(s.outcome).toBe("halted_max_corrections");
    const feedback =
      fake.of("fake/coder").find((t) => t.includes("Files outside docs/ changed")) ?? "";
    expect(feedback).toContain("src/oops.ts");
  });

  test("agente que não cria nenhuma spec falha com motivo claro", async () => {
    const fake = new FakeLLM([reply({ content: "não sei" })]);
    const s = await run(await orch(fake));
    expect(s.outcome).toBe("sem_spec");
  });

  test("wiki desligada: o workflow recusa em vez de escrever sem rede de segurança", async () => {
    configure("[wiki]\nenabled = false\n");
    const s = await run(await orch(new FakeLLM([])));
    expect(s.outcome).toBe("wiki_inativa");
  });

  test("--spec no workflow spec revisa a existente e NÃO exige fechá-la", async () => {
    fx.write(
      "docs/spec/SPEC-0002-fluxo-de-revisao.md",
      SPEC_OK.replace("Revisão humana.", "Revisão humana (v0)."),
    );
    const fake = new FakeLLM([
      reply({ toolCalls: [write("1", SPEC_PATH, SPEC_OK)] }),
      reply({ content: "revisei" }),
      reply({ content: "APROVADO\nok" }),
    ]);
    const o = await orch(fake);
    const s = await o.run("refine a SPEC-0002", { workflow: "spec", spec: "SPEC-0002" });
    expect(s.outcome).toBe("completed");
    // o texto das chamadas é JSON: as aspas do atributo chegam escapadas
    expect(fake.of("fake/coder")[0]).toContain(
      '<page path=\\"docs/spec/SPEC-0002-fluxo-de-revisao.md\\"',
    );
  });
});
