// ADR-0020: a wiki dentro do fluxo autônomo (briefing, portão de regressão, fechamento de
// spec, impacto no revisor), de ponta a ponta com LLM falso e um repositório git real.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import { type LLMReply, type Message, contentText } from "../../src/kernel/llm.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";
import { ADR_1, type Fixture, SPEC_1, healthy, makeFixture, syncIndex } from "../wiki/fixture.ts";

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
  calls: { model: string; text: string; first: string }[] = [];
  constructor(private script: LLMReply[]) {}
  async complete(m: Message[], _t: unknown, model: string | null) {
    const first = m[1] ? contentText(m[1].content) : "";
    this.calls.push({ model: model ?? "fake/coder", text: JSON.stringify(m), first });
    return this.script.shift() as LLMReply;
  }
  coder(): string[] {
    return this.calls.filter((c) => c.model === "fake/coder").map((c) => c.text);
  }
  reviewer(): string[] {
    return this.calls.filter((c) => c.model === "fake/reviewer").map((c) => c.text);
  }
}

function git(dir: string, ...args: string[]): void {
  const r = Bun.spawnSync(["git", "-c", "user.email=t@t", "-c", "user.name=t", ...args], {
    cwd: dir,
  });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
}

describe("wiki no fluxo autônomo (ADR-0020)", () => {
  let fx: Fixture;

  beforeEach(() => {
    fx = makeFixture();
    fx.write(
      ".ai/agents/main.md",
      // ADR-0032 (X4): com `skill_open`, o `main` recebe o `<available_skills>` cuja ordem se confere
      "---\nname: main\ndescription: d\ntools: write_file, read_file, skill_open\n---\nprompt de main\n",
    );
    fx.write(
      ".ai/agents/reviewer.md",
      "---\nname: reviewer\ndescription: d\ntools: read_file\n---\nprompt de reviewer\n",
    );
    healthy(fx);
    git(fx.root, "init", "-q");
  });
  afterEach(() => fx.cleanup());

  function config(extra = ""): void {
    fx.write(
      "config.toml",
      `[operations]\nbackend = "local"\n[models]\nmain = "fake/coder"\nreviewer = "fake/reviewer"\n[budget]\nmax_correction_loops = 2\n[validation]\nreview_enabled = true\n[[validation.gates]]\nname = "testes"\ncmd = "true"\n${extra}`,
    );
  }

  function commitAll(): void {
    git(fx.root, "add", "-A");
    git(fx.root, "commit", "-q", "-m", "base");
  }

  async function orch(fake: FakeLLM): Promise<Orchestrator> {
    const o = new Orchestrator(await loadConfig(fx.root), { echo: false });
    o.llm = fake as never;
    o.rebuildRegistry();
    return o;
  }

  test("briefing: catálogo sempre; página nomeada por ID vem inteira", async () => {
    config();
    commitAll();
    const fake = new FakeLLM([reply({ content: "feito" }), reply({ content: "APROVADO\nok" })]);
    const s = await (await orch(fake)).run("implemente a SPEC-0001");
    expect(s.outcome).toBe("completed");
    const first = fake.coder()[0] ?? "";
    expect(first).toContain("<wiki>");
    expect(first).toContain("ADR-0001");
    expect(first).toContain("<page path=");
    expect(first).toContain("docs/spec/SPEC-0001-fiacao.md");
  });

  // SPEC-0013 Q41: ordem estável → volátil. A wiki muda entre duas runs (página nova, catálogo
  // diferente) e o prefixo de messages[1] até o fim dos portões continua byte a byte igual,
  // então o cache do provedor segue acertando a parte estável.
  test("Q41.1 wiki alterada entre runs: prefixo até </validation_gates> idêntico", async () => {
    config();
    fx.write(
      ".ai/skills/exemplo/SKILL.md",
      "---\nname: exemplo\ndescription: skill de teste\n---\ncorpo\n",
    );
    commitAll();
    const task = "implemente a SPEC-0001";
    const firstOf = async (): Promise<string> => {
      const fake = new FakeLLM([reply({ content: "feito" }), reply({ content: "APROVADO\nok" })]);
      const s = await (await orch(fake)).run(task);
      expect(s.outcome).toBe("completed");
      return fake.calls.find((c) => c.model === "fake/coder")?.first ?? "";
    };
    const before = await firstOf();
    fx.write(
      "docs/adr/ADR-0002-nova.md",
      ADR_1.replace("0001", "0002").replace("Um loop só", "Página nova"),
    );
    syncIndex(fx);
    commitAll();
    const after = await firstOf();

    const END = "</validation_gates>";
    const cut = (t: string) => t.slice(0, t.indexOf(END) + END.length);
    expect(before.indexOf(END)).toBeGreaterThan(0);
    expect(cut(after)).toBe(cut(before));
    expect(after).not.toBe(before); // a wiki mudou de fato, só depois do prefixo
    expect(after).toContain("ADR-0002");
    // instruções → skills → portões → catálogo → pré-carga → tarefa
    // a tag em linha própria: o texto do `<run_context>` cita `<task>` e `<validation_gates>`.
    const at = (tag: string) => after.search(new RegExp(`^${tag}$`, "m"));
    const order = [
      "<available_skills>",
      "<validation_gates>",
      "</run_context>",
      "<wiki>",
      "<wiki_preload>",
      "<task>",
    ].map(at);
    expect(order.every((i) => i >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  test("[wiki] enabled=false: nada de briefing e nada de portão", async () => {
    config("[wiki]\nenabled = false\n");
    commitAll();
    const fake = new FakeLLM([
      reply({
        toolCalls: [
          write("1", "docs/adr/ADR-0001-um-loop.md", `${ADR_1}\nVeja \`src/sumiu.ts\`.\n`),
        ],
      }),
      reply({ content: "feito" }),
      reply({ content: "APROVADO\nok" }),
    ]);
    const s = await (await orch(fake)).run("implemente");
    expect(s.outcome).toBe("completed");
    expect(s.correctionLoops).toBe(0);
    expect(fake.coder()[0]).not.toContain("<wiki>");
  });

  test("regressão de wiki reprova o VALIDATE; o feedback volta ao agente, que corrige", async () => {
    config();
    commitAll();
    const fake = new FakeLLM([
      reply({
        toolCalls: [
          write("1", "docs/adr/ADR-0001-um-loop.md", `${ADR_1}\nVeja \`src/sumiu.ts\`.\n`),
        ],
      }),
      reply({ content: "implementei" }),
      reply({ toolCalls: [write("2", "docs/adr/ADR-0001-um-loop.md", ADR_1)] }),
      reply({ content: "corrigido" }),
      reply({ content: "APROVADO\nok" }),
    ]);
    const s = await (await orch(fake)).run("implemente");
    expect(s.outcome).toBe("completed");
    expect(s.correctionLoops).toBe(1);
    expect(s.validation).toContain("wiki-regressao=ok");
    const correction = fake.coder().find((t) => t.includes("A wiki regrediu")) ?? "";
    expect(correction).toContain("caminho-quebrado");
    expect(correction).toContain("src/sumiu.ts");
  });

  test("backlog antigo não bloqueia: aviso que já existia no começo passa", async () => {
    fx.write("docs/adr/ADR-0001-um-loop.md", `${ADR_1}\nVeja \`src/antigo.ts\`.\n`);
    syncIndex(fx);
    config();
    commitAll();
    const fake = new FakeLLM([reply({ content: "feito" }), reply({ content: "APROVADO\nok" })]);
    const s = await (await orch(fake)).run("implemente");
    expect(s.outcome).toBe("completed");
    expect(s.correctionLoops).toBe(0);
  });

  test("índice é regenerado pelo harness: o agente não precisa rodar `hx wiki index`", async () => {
    config();
    commitAll();
    const fake = new FakeLLM([
      reply({
        toolCalls: [
          write(
            "1",
            "docs/adr/ADR-0002-nova.md",
            ADR_1.replace("0001", "0002").replace("Implementado em SPEC-0001.", "Veja ADR-0001."),
          ),
          write("2", "docs/adr/ADR-0001-um-loop.md", `${ADR_1}\nVeja ADR-0002.\n`),
        ],
      }),
      reply({ content: "feito" }),
      reply({ content: "APROVADO\nok" }),
    ]);
    const s = await (await orch(fake)).run("documente");
    expect(s.outcome).toBe("completed");
    expect(s.correctionLoops).toBe(0);
    expect(readFileSync(join(fx.root, "docs/index.md"), "utf-8")).toContain("ADR-0002");
  });

  test("--spec: spec 'proposta' reprova; ao fechar, passa e o log registra", async () => {
    fx.write("docs/spec/SPEC-0001-fiacao.md", SPEC_1);
    syncIndex(fx);
    config();
    commitAll();
    const fake = new FakeLLM([
      reply({ content: "implementei o código" }),
      reply({
        toolCalls: [
          write(
            "1",
            "docs/spec/SPEC-0001-fiacao.md",
            SPEC_1.replace("proposta", "implementada (run de teste)"),
          ),
        ],
      }),
      reply({ content: "spec fechada" }),
      reply({ content: "APROVADO\nok" }),
      // SPEC-0016 L4: com --spec, o DOCUMENT pede as três seções da página da feature.
      reply({
        content:
          "## Resumo\nFiação.\n## Entrada de changelog\nAdicionado: fiação.\n## Pendências\nNenhuma.",
      }),
    ]);
    const s = await (await orch(fake)).run("implemente a spec", { spec: "SPEC-0001" });
    expect(s.outcome).toBe("completed");
    expect(s.correctionLoops).toBe(1);
    expect(fake.coder().some((t) => t.includes("ainda está 'proposta'"))).toBe(true);
    const log = readFileSync(join(fx.root, "docs/log.md"), "utf-8");
    expect(log).toMatch(/spec \| SPEC-0001 implementada/);
  });

  test("--spec sem wiki no projeto é erro explícito, não silêncio", async () => {
    fx.write("config.toml", '[operations]\nbackend = "local"\n[models]\nmain = "fake/coder"\n');
    Bun.spawnSync(["rm", "-rf", join(fx.root, "docs")]);
    const o = await orch(new FakeLLM([]));
    await expect(o.run("x", { spec: "SPEC-0001" })).rejects.toThrow(/wiki/);
  });

  test("impacto: o revisor recebe as páginas que citam arquivos alterados", async () => {
    fx.write("docs/adr/ADR-0001-um-loop.md", `${ADR_1}\nO loop vive em \`src/loop.ts\`.\n`);
    fx.write("src/loop.ts", "export const v = 1;\n");
    syncIndex(fx);
    config();
    commitAll();
    const fake = new FakeLLM([
      reply({ toolCalls: [write("1", "src/loop.ts", "export const v = 2;\n")] }),
      reply({ content: "mudei o loop" }),
      reply({ content: "APROVADO\nok" }),
    ]);
    const s = await (await orch(fake)).run("mude o loop");
    expect(s.outcome).toBe("completed");
    const review = fake.reviewer()[0] ?? "";
    expect(review).toContain("Wiki pages that cite files changed");
    expect(review).toContain("docs/adr/ADR-0001-um-loop.md");
  });

  test("sem impacto, o revisor não recebe nota de wiki", async () => {
    config();
    commitAll();
    const fake = new FakeLLM([
      reply({ toolCalls: [write("1", "src/novo.ts", "export {};\n")] }),
      reply({ content: "feito" }),
      reply({ content: "APROVADO\nok" }),
    ]);
    await (await orch(fake)).run("crie novo");
    expect(fake.reviewer()[0]).not.toContain("Wiki pages that cite");
  });

  test("edições de docs/ na run viram entrada de log automática", async () => {
    config();
    commitAll();
    const fake = new FakeLLM([
      reply({ toolCalls: [write("1", "docs/adr/ADR-0001-um-loop.md", `${ADR_1}\nAcréscimo.\n`)] }),
      reply({ content: "feito" }),
      reply({ content: "APROVADO\nok" }),
    ]);
    const s = await (await orch(fake)).run("documente");
    expect(s.outcome).toBe("completed");
    expect(readFileSync(join(fx.root, "docs/log.md"), "utf-8")).toMatch(
      /edit \| run .* atualizou docs\/adr\/ADR-0001-um-loop\.md/,
    );
  });
});
