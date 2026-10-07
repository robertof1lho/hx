// SPEC-0013 Q44: as fases DRAFT/CORRECT do workflow `spec` rodam o curador como worker
// (`wiki-curator`, write_paths = docs/**); `escopo-docs` segue como defesa em profundidade.
// O sandbox é injetado (`sandboxFor`): o jail real é coberto em test/workers/wiki-curator.test.ts.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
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
    if (!next) throw new Error(`roteiro esgotado na chamada ${this.calls.length}`);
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

const WRITE_SCOPE = 'write_paths = ["docs/**"]';
const CURATOR_WORKER = `
[workers.wiki-curator]
base = "code-writer"
agent = "curator"
read_paths = ["docs/**", "src/**"]
${WRITE_SCOPE}
tools = ["read_file", "list_dir", "write_file", "edit_file", "skill_open"]
skills = ["wiki"]
`;

// `[operations] backend = "local"`: o orquestrador do teste roda sem jail (Q31 tornou o jail o
// padrão). O worker não herda isso — `workerOperations` converte `local` em ai-jail (F31).
const CONFIG = (extraBudget = "max_correction_loops = 2") =>
  `[models]\nmain = "fake/coder"\nreviewer = "fake/reviewer"\n[operations]\nbackend = "local"\n[budget]\n${extraBudget}\n[validation]\nreview_enabled = true\n`;

describe("workflow spec com o curador como worker (Q44)", () => {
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
    fx.write(".ai/workers.toml", CURATOR_WORKER);
    fx.write("src/keep.ts", "export {};\n");
    healthy(fx);
    fx.write("config.toml", CONFIG());
    const git = (...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: fx.root });
    git("init", "-q");
    git("add", "-A");
    git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "base");
  });
  afterEach(() => fx.cleanup());

  async function orch(fake: FakeLLM, injectSandbox = true): Promise<Orchestrator> {
    const o = new Orchestrator(await loadConfig(fx.root), {
      echo: false,
      workerDeps: injectSandbox ? { sandboxFor: (ops) => ops, retryDelayMs: 0 } : {},
    });
    o.llm = fake as never;
    o.rebuildRegistry();
    return o;
  }

  const run = (o: Orchestrator) => o.run("especifique o fluxo de revisão", { workflow: "spec" });
  const events = (o: Orchestrator, kind: string): Record<string, unknown>[] =>
    readFileSync(join(o.runDir, "events.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .filter((e) => e.kind === kind);

  test("Q44.8 DRAFT roda como worker wiki-curator (perfil curator, instrução sem a CLI hx)", async () => {
    const fake = new FakeLLM([
      reply({ toolCalls: [write("1", SPEC_PATH, SPEC_OK)] }),
      reply({ content: "spec escrita" }),
      reply({ content: "APROVADO\nsólida" }),
    ]);
    const o = await orch(fake);
    const s = await run(o);
    expect(s.outcome).toBe("completed");
    expect(events(o, "worker_spawned").map((e) => e.name)).toEqual(["wiki-curator"]);
    const first = fake.of("fake/coder")[0] ?? "";
    expect(first).toContain("prompt do curador");
    expect(first).toContain("<wiki>"); // o briefing da wiki chega ao worker
    // a CLI `hx` não existe no jail: o harness reserva o número e entrega o esqueleto
    expect(first).toContain("docs/spec/SPEC-0002-");
    expect(first).toContain("## 2. Domínio"); // SPEC-0016 D1: o esqueleto vem do template
    expect(first).toContain("## 5. Critérios de aceite");
    expect(first).not.toContain("hx wiki new spec");
    const state = JSON.parse(readFileSync(join(o.runDir, "state.json"), "utf8")) as {
      workers: Record<string, { name: string; status: string }>;
    };
    expect(Object.values(state.workers).map((w) => `${w.name}:${w.status}`)).toEqual([
      "wiki-curator:completed",
    ]);
    expect(readFileSync(join(fx.root, "docs/index.md"), "utf-8")).toContain("SPEC-0002");
  });

  test("Q44.9 CORRECT também roda como worker, com o feedback dos portões", async () => {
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
    const o = await orch(fake);
    const s = await run(o);
    expect(s.outcome).toBe("completed");
    expect(s.correctionLoops).toBe(1);
    expect(events(o, "worker_spawned").map((e) => e.name)).toEqual([
      "wiki-curator",
      "wiki-curator",
    ]);
    const correction = fake.of("fake/coder").find((t) => t.includes("is incomplete")) ?? "";
    expect(correction).toContain("sem 'Como se verifica'");
  });

  test("Q44.1 escrita do curador fora de docs/ é negada na origem, não só reprovada no portão", async () => {
    const fake = new FakeLLM([
      reply({
        toolCalls: [write("1", SPEC_PATH, SPEC_OK), write("2", "src/oops.ts", "export {};\n")],
      }),
      reply({ content: "pronto" }),
      reply({ content: "APROVADO\nok" }),
    ]);
    const o = await orch(fake);
    const s = await run(o);
    expect(existsSync(join(fx.root, "src/oops.ts"))).toBe(false);
    expect(s.outcome).toBe("completed"); // nada fora de docs/: o portão não tem o que reprovar
    // .ai/PROMPTING.md: o worker também recebe o <run_context>, com a capacidade efetiva
    const first = fake.of("fake/coder")[0] ?? "";
    expect(first).toContain("<run_context>");
    expect(first).toContain("workflow: spec");
    expect(first).toContain("- backend: worker jail");
    expect(first).toContain("escopo-docs: (built-in)");
    const denial = fake.of("fake/coder").find((t) => t.includes("not granted for write")) ?? "";
    expect(denial).toContain("src/oops.ts");
  });

  test("Q44.10 defesa em profundidade: política ampliada por engano, escopo-docs ainda reprova", async () => {
    fx.write(
      ".ai/workers.toml",
      CURATOR_WORKER.replace(WRITE_SCOPE, 'write_paths = ["docs/**", "src/**"]'),
    );
    fx.write("config.toml", CONFIG("max_correction_loops = 1\nmax_model_escalations = 0"));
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

  test("Q44.11 sem wiki-curator na política, recua ao agente `curator` e avisa no log", async () => {
    fx.write(
      ".ai/workers.toml",
      '[workers.reader]\nbase = "reader"\nread_paths = ["src/**"]\ntools = ["read_file"]\n',
    );
    const fake = new FakeLLM([
      reply({ toolCalls: [write("1", SPEC_PATH, SPEC_OK)] }),
      reply({ content: "spec escrita" }),
      reply({ content: "APROVADO\nsólida" }),
    ]);
    const o = await orch(fake);
    const s = await run(o);
    expect(s.outcome).toBe("completed");
    expect(events(o, "worker_spawned")).toHaveLength(0);
    expect(events(o, "wiki_curator_fallback")).toHaveLength(1);
    expect(fake.of("fake/coder")[0]).toContain("hx wiki new spec");
  });

  test("Q44.12 sem ai-jail o worker falha ANTES do modelo, com mensagem explícita e classe env (não 'sem_spec')", async () => {
    const fake = new FakeLLM([reply({ toolCalls: [write("1", SPEC_PATH, SPEC_OK)] })]);
    // sem `sandboxFor`: o backend `local` vira ai-jail; com o PATH sem ele o worker nem sobe.
    const o = await orch(fake, false);
    const prev = process.env.PATH;
    process.env.PATH = "/usr/bin:/bin"; // sem ~/.local/bin (ai-jail), com git
    try {
      await expect(run(o)).rejects.toThrow(/jail indisponível \(instale o ai-jail/);
    } finally {
      process.env.PATH = prev;
    }
    expect(fake.calls).toHaveLength(0); // nenhum modelo foi chamado
    expect(existsSync(join(fx.root, SPEC_PATH))).toBe(false);
    const report = JSON.parse(readFileSync(join(o.runDir, "report.json"), "utf8")) as {
      outcome: string;
      failureClass?: string;
    };
    expect(report.outcome).toBe("failed_exception");
    expect(report.failureClass).toBe("env");
    expect(report.outcome).not.toBe("sem_spec");
  });

  test.skipIf(!Bun.which("ai-jail"))(
    "Q44.2 ai-jail REAL: o workflow spec conclui com o curador gravando em docs/ pelo jail; src/ segue intocado",
    async () => {
      const fake = new FakeLLM([
        reply({
          toolCalls: [write("1", SPEC_PATH, SPEC_OK), write("2", "src/oops.ts", "export {};\n")],
        }),
        reply({ content: "spec escrita" }),
        reply({ content: "APROVADO\nsólida" }),
      ]);
      const o = await orch(fake, false); // sem `sandboxFor`: o ai-jail de verdade
      const s = await run(o);
      expect(s.outcome).toBe("completed");
      expect(readFileSync(join(fx.root, SPEC_PATH), "utf8")).toContain("# SPEC-0002");
      expect(existsSync(join(fx.root, "src/oops.ts"))).toBe(false);
      const denial = fake.of("fake/coder").find((t) => t.includes("not granted for write")) ?? "";
      expect(denial).toContain("src/oops.ts");
      const spawned = events(o, "worker_spawned")[0] as { capabilitySummary?: { jail?: boolean } };
      expect(spawned.capabilitySummary?.jail).toBe(true);
    },
    60_000,
  );

  test("Q44.12b com `jail = false` declarado (worker sem shell) o curador roda sem ai-jail, só com a política em código", async () => {
    fx.write(
      ".ai/workers.toml",
      CURATOR_WORKER.replace(WRITE_SCOPE, `${WRITE_SCOPE}\njail = false`),
    );
    const fake = new FakeLLM([
      reply({ toolCalls: [write("1", SPEC_PATH, SPEC_OK), write("2", "src/oops.ts", "x\n")] }),
      reply({ content: "spec escrita" }),
      reply({ content: "APROVADO\nsólida" }),
    ]);
    const o = await orch(fake, false);
    const prev = process.env.PATH;
    process.env.PATH = "/usr/bin:/bin"; // sem ~/.local/bin (ai-jail), com git
    try {
      const s = await run(o);
      expect(s.outcome).toBe("completed");
    } finally {
      process.env.PATH = prev;
    }
    expect(existsSync(join(fx.root, SPEC_PATH))).toBe(true);
    expect(existsSync(join(fx.root, "src/oops.ts"))).toBe(false); // a política em código nega
    const spawned = events(o, "worker_spawned")[0] as { capabilitySummary?: { jail?: boolean } };
    expect(spawned.capabilitySummary?.jail).toBe(false); // o evento registra que não houve jail
  });
});
