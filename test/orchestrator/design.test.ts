// SPEC-0012 (8a.2/8a.3): o contrato de design chega ao modelo só em tarefas de UI,
// o reviewer de UI recebe contrato + checklist e o report.json registra o bloco `design`.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import type { ContentPart, LLMReply, Message } from "../../src/kernel/llm.ts";
import { stablePrefixEnd, wireMessages } from "../../src/kernel/prompt-cache.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";
import type { Workflow } from "../../src/workflows/types.ts";
import { validDesign } from "../design/fixture.ts";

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

function projeto(
  o: {
    design?: string;
    reviewerTools?: string;
    workers?: string;
    reviewerMaxIter?: number;
    extraValidation?: string;
  } = {},
): string {
  const d = mkdtempSync(join(tmpdir(), "hx-design-run-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  writeFileSync(
    join(d, ".ai", "agents", "main.md"),
    "---\nname: main\ndescription: d\ntools: write_file\n---\nprompt de main\n",
  );
  writeFileSync(
    join(d, ".ai", "agents", "reviewer.md"),
    `---\nname: reviewer\ndescription: d\ntools: ${o.reviewerTools ?? "read_file"}\n${o.reviewerMaxIter ? `max_iterations: ${o.reviewerMaxIter}\n` : ""}---\nprompt de reviewer\n`,
  );
  if (o.design !== undefined) writeFileSync(join(d, ".ai", "design.md"), o.design);
  if (o.workers !== undefined) writeFileSync(join(d, ".ai", "workers.toml"), o.workers);
  writeFileSync(
    join(d, "config.toml"),
    `[operations]\nbackend = "local"\n[models]\nmain = "fake/coder"\nreviewer = "fake/reviewer"\n[validation]\nreview_enabled = true\n${o.extraValidation ?? ""}[[validation.gates]]\nname = "trivial"\ncmd = "true"\n`,
  );
  return d;
}

/** Separa o que cada papel viu: coder (fake/coder) e reviewer (fake/reviewer). */
class SpyLLM {
  seen: { model: string | null; messages: Message[] }[] = [];
  defaultModel = "fake/coder";
  /**
   * "loop": o reviewer pede ferramenta enquanto as tem (esgota max_iterations); no turno final
   * sem ferramentas (ADR-0031) responde `finalReply`.
   */
  constructor(
    private readonly reviewerReply: string | "loop" = "APROVADO\nok",
    private readonly finalReply = "",
  ) {}
  /** Última mensagem de cada chamada do reviewer sem ferramentas (o turno final). */
  toolless: string[] = [];
  async complete(m: Message[], t: unknown, model: string | null): Promise<LLMReply> {
    this.seen.push({ model: model ?? this.defaultModel, messages: m });
    const rev = model === "fake/reviewer";
    if (rev && t === null) {
      this.toolless.push(String(m.at(-1)?.content ?? ""));
      return {
        content: this.finalReply,
        toolCalls: [],
        raw: null,
        usage: { inputTokens: 10, outputTokens: 2, costUsd: 0.0001 },
        provider: null,
      };
    }
    const loop = rev && this.reviewerReply === "loop";
    return {
      content: rev ? (loop ? "" : this.reviewerReply) : "pronto",
      toolCalls: loop
        ? [{ id: `c${this.seen.length}`, name: "read_file", arguments: '{"path":"config.toml"}' }]
        : [],
      raw: null,
      usage: { inputTokens: 10, outputTokens: 2, costUsd: 0.0001 },
      provider: null,
    };
  }
  text(model: string): string {
    return this.seen
      .filter((s) => s.model === model)
      .flatMap((s) => s.messages)
      .map((x) => JSON.stringify(x))
      .join("\n");
  }
}

async function orchFor(
  dir: string,
  reviewerReply?: string,
  finalReply?: string,
): Promise<{ orch: Orchestrator; spy: SpyLLM }> {
  const orch = new Orchestrator(await loadConfig(dir), { echo: false });
  const spy = new SpyLLM(reviewerReply, finalReply);
  orch.llm = spy as never;
  orch.rebuildRegistry();
  return { orch, spy };
}

function report(runDir: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(runDir, "report.json"), "utf8"));
}

test("F38: design.md ausente — prompt idêntico com ou sem --ui e report sem bloco design", async () => {
  const a = await orchFor(projeto());
  const s = await a.orch.run("tarefa");
  const b = await orchFor(projeto());
  await b.orch.run("tarefa", { ui: true });
  expect(a.spy.text("fake/coder")).toBe(b.spy.text("fake/coder"));
  expect(a.spy.text("fake/coder")).not.toContain("design");
  expect(a.spy.text("fake/reviewer")).not.toContain("design");
  expect("design" in report(s.runDir)).toBe(false);
}, 15_000);

test("F38/F41: run comum com contrato vê só o catálogo, nunca o corpo", async () => {
  const { orch, spy } = await orchFor(projeto({ design: validDesign() }));
  const s = await orch.run("tarefa");
  const coder = spy.text("fake/coder");
  expect(coder).toContain("design_available");
  expect(coder).toContain("Planejador sóbrio");
  expect(coder).not.toContain("regra de Restrições");
  expect(spy.text("fake/reviewer")).not.toContain("regra de Restrições");
  expect(report(s.runDir).design).toEqual({
    contractPath: ".ai/design.md",
    title: "Planejador sóbrio",
    applied: false,
    diagnostics: [],
  });
}, 15_000);

test("F41: hx run --ui carrega o contrato inteiro (≤ 32 KiB) antes de planejar", async () => {
  const { orch, spy } = await orchFor(projeto({ design: validDesign() }));
  await orch.run("tarefa", { ui: true });
  const first = spy.seen[0];
  expect(first?.model).toBe("fake/coder");
  const firstText = JSON.stringify(first?.messages);
  expect(firstText).toContain("design_contract");
  expect(firstText).toContain("regra de Restrições");
  expect(firstText).not.toContain("design_available");
}, 15_000);

function comSkillDeUI(dir: string): string {
  mkdirSync(join(dir, ".ai", "skills", "frontend-web"), { recursive: true });
  writeFileSync(
    join(dir, ".ai", "skills", "frontend-web", "SKILL.md"),
    "---\nname: frontend-web\ndescription: UI craft.\n---\ncorpo\n",
  );
  return dir;
}

test("ADR-0033: hx run --ui com contrato aplicado nomeia a skill frontend-web; run comum não", async () => {
  const rota = "follow it: fix the direction from the design contract";
  const ui = await orchFor(comSkillDeUI(projeto({ design: validDesign() })));
  await ui.orch.run("tarefa", { ui: true });
  expect(ui.spy.text("fake/coder")).toContain(rota);
  const comum = await orchFor(comSkillDeUI(projeto({ design: validDesign() })));
  await comum.orch.run("tarefa");
  expect(comum.spy.text("fake/coder")).not.toContain(rota);
}, 15_000);

test("ADR-0033: sem a skill frontend-web no catálogo, o run --ui não a nomeia", async () => {
  const { orch, spy } = await orchFor(projeto({ design: validDesign() }));
  await orch.run("tarefa", { ui: true });
  expect(spy.text("fake/coder")).not.toContain("frontend-web");
}, 15_000);

test("F43/F44: reviewer de UI recebe contrato + checklist; report registra aplicação e veredito", async () => {
  const { orch, spy } = await orchFor(projeto({ design: validDesign() }));
  const s = await orch.run("tarefa", { ui: true });
  const rev = spy.text("fake/reviewer");
  expect(rev).toContain("design_contract");
  expect(rev).toContain("This is a UI task");
  expect(rev).toContain("git diff");
  expect(report(s.runDir).design).toEqual({
    contractPath: ".ai/design.md",
    title: "Planejador sóbrio",
    applied: true,
    diagnostics: [],
    review: { checklist: true, approved: true, status: "approved" },
  });
}, 15_000);

function reviewCalls(spy: SpyLLM): number {
  return spy.seen.filter((s) => s.model === "fake/reviewer").length;
}

test("U1: review de UI que esgota as iterações sem veredito grava design.review no_verdict", async () => {
  const dir = projeto({
    design: validDesign(),
    reviewerMaxIter: 2,
    extraValidation: "ui_review_max_iterations = 4\n",
  });
  const { orch } = await orchFor(dir, "loop");
  const s = await orch.run("tarefa", { ui: true });
  expect(s.outcome).toBe("halted_unreviewed");
  expect((report(s.runDir).design as Record<string, unknown>).review).toEqual({
    checklist: true,
    approved: null,
    status: "no_verdict",
  });
}, 15_000);

test("C2/ADR-0031: reviewer em max_iterations recebe o turno final de veredito, mesmo sem final_verdict no perfil", async () => {
  const { orch, spy } = await orchFor(projeto({ reviewerMaxIter: 2 }), "loop", "APPROVED\nvi tudo");
  const s = await orch.run("tarefa");
  expect(spy.toolless).toHaveLength(1);
  expect(spy.toolless[0]).toContain("[final verdict]");
  expect(spy.toolless[0]).toContain("no file:line evidence");
  expect(s.outcome).toBe("completed");
  expect(report(s.runDir).review).toEqual({ status: "approved" });
}, 15_000);

test("C2/ADR-0031 (era Q02.1): reviewer em max_iterations sem veredito não aprova — halted_unreviewed", async () => {
  const { orch, spy } = await orchFor(projeto({ reviewerMaxIter: 2 }), "loop");
  const s = await orch.run("tarefa");
  expect(spy.toolless).toHaveLength(1);
  expect(s.outcome).toBe("halted_unreviewed");
  expect(s.correctionLoops).toBe(0);
  const r = report(s.runDir);
  expect(r.outcome).toBe("halted_unreviewed");
  expect(r.failureClass).toBe("agent");
  expect(r.review).toEqual({ status: "no_verdict" });
  const events = readFileSync(join(s.runDir, "events.jsonl"), "utf8");
  expect(events).toMatch(/"kind":"run_end".*"outcome":"halted_unreviewed"/);
}, 15_000);

test("C2/ADR-0031 (era Q02.2): reviewer sem APPROVED/REJECTED na 1ª linha gera halted_unreviewed", async () => {
  const { orch } = await orchFor(projeto(), "talvez\nnão sei");
  const s = await orch.run("tarefa");
  expect(s.outcome).toBe("halted_unreviewed");
  expect(report(s.runDir).review).toEqual({ status: "no_verdict" });
}, 15_000);

test("U2: reviewer de UI sem veredito grava status no_verdict", async () => {
  const { orch } = await orchFor(projeto({ design: validDesign() }), "talvez\nnão sei");
  const s = await orch.run("tarefa", { ui: true });
  expect((report(s.runDir).design as Record<string, unknown>).review).toEqual({
    checklist: true,
    approved: null,
    status: "no_verdict",
  });
}, 15_000);

test("veredito em markdown (**REPROVADO**, # APROVADO) é reconhecido", async () => {
  // Achado no run real da onda 1: o reviewer respondeu "**REPROVADO**" e o hx
  // registrou "sem veredito".
  for (const [reply, status] of [
    ["**REPROVADO**\nruim", "rejected"],
    ["# APROVADO\nok", "approved"],
  ] as const) {
    const { orch } = await orchFor(projeto({ design: validDesign() }), reply);
    const s = await orch.run("tarefa", { ui: true });
    const review = (report(s.runDir).design as Record<string, unknown>).review as Record<
      string,
      unknown
    >;
    expect(review.status).toBe(status);
  }
}, 30_000);

test("U3: REPROVADO de UI segue gravando approved false, com status rejected", async () => {
  const { orch } = await orchFor(projeto({ design: validDesign() }), "REPROVADO\nruim");
  const s = await orch.run("tarefa", { ui: true });
  expect((report(s.runDir).design as Record<string, unknown>).review).toEqual({
    checklist: true,
    approved: false,
    status: "rejected",
  });
}, 30_000);

test("U4: review de UI recebe orçamento maior de iterações; review comum mantém o do perfil", async () => {
  const opts = {
    design: validDesign(),
    reviewerMaxIter: 2,
    extraValidation: "ui_review_max_iterations = 4\n",
  };
  // +1 em cada: o turno final sem ferramentas (ADR-0031)
  const ui = await orchFor(projeto(opts), "loop");
  await ui.orch.run("tarefa", { ui: true });
  expect(reviewCalls(ui.spy)).toBe(5);
  const plain = await orchFor(projeto(opts), "loop");
  await plain.orch.run("tarefa");
  expect(reviewCalls(plain.spy)).toBe(3);
  // perfil acima do piso não é reduzido
  const big = await orchFor(projeto({ ...opts, reviewerMaxIter: 5 }), "loop");
  await big.orch.run("tarefa", { ui: true });
  // 5 e não 6: a 5ª leitura idêntica dispara repetition_limit (o spy repete os argumentos),
  // fim que não é limite de iterações nem de exploração — sem turno final
  expect(reviewCalls(big.spy)).toBe(5);
}, 30_000);

test("U4: ui_review_max_iterations tem default 30", async () => {
  expect((await loadConfig(projeto())).uiReviewMaxIterations).toBe(30);
});

/** Coder faz `coderCalls` chamadas (tool calls) antes de terminar; reviewer conforme a resposta. */
class LongCoderLLM extends SpyLLM {
  constructor(
    private readonly coderCalls: number,
    reviewerReply: string,
  ) {
    super(reviewerReply);
  }
  override async complete(m: Message[], t: unknown, model: string | null): Promise<LLMReply> {
    const coder = (model ?? this.defaultModel) === "fake/coder";
    const n = this.seen.filter((s) => s.model === "fake/coder").length;
    const reply = await super.complete(m, t, model);
    if (coder && n + 1 < this.coderCalls) {
      return {
        ...reply,
        content: "",
        toolCalls: [
          { id: `w${n}`, name: "write_file", arguments: `{"path":"f${n}.txt","content":"x"}` },
        ],
      };
    }
    return reply;
  }
}

function projetoComTeto(maxLlmCalls: number): string {
  const d = projeto({ design: validDesign() });
  const cfg = readFileSync(join(d, "config.toml"), "utf8");
  writeFileSync(join(d, "config.toml"), `[budget]\nmax_llm_calls = ${maxLlmCalls}\n${cfg}`);
  return d;
}

test("B1: implementação longa (17 de 20 chamadas) não deixa o review de UI sem orçamento", async () => {
  const orch = new Orchestrator(await loadConfig(projetoComTeto(20)), { echo: false });
  const spy = new LongCoderLLM(17, "REPROVADO\nfalta contraste");
  orch.llm = spy as never;
  orch.rebuildRegistry();
  const s = await orch.run("tarefa", { ui: true });
  expect(spy.seen.filter((x) => x.model === "fake/coder").length).toBeGreaterThanOrEqual(17);
  expect((report(s.runDir).design as Record<string, unknown>).review).toEqual({
    checklist: true,
    approved: false,
    status: "rejected",
  });
}, 30_000);

test("B2: teto global de max_llm_calls nunca é ultrapassado, nem com reviewer em loop", async () => {
  const orch = new Orchestrator(await loadConfig(projetoComTeto(20)), { echo: false });
  const spy = new LongCoderLLM(15, "loop");
  orch.llm = spy as never;
  orch.rebuildRegistry();
  await orch.run("tarefa", { ui: true });
  expect(spy.seen.length).toBeLessThanOrEqual(20);
  expect(orch.spend.llmCalls).toBeLessThanOrEqual(20);
}, 30_000);

test("U5: run sem UI e sem contrato não ganha bloco design, mesmo com review inconclusivo", async () => {
  const { orch } = await orchFor(projeto({ reviewerMaxIter: 2 }), "loop");
  const s = await orch.run("tarefa");
  expect("design" in report(s.runDir)).toBe(false);
}, 15_000);

test("design.md inválido não quebra o run, mesmo com --ui: não aplica e registra diagnósticos", async () => {
  const { orch, spy } = await orchFor(projeto({ design: "# T\n\n## Inventado\nx\n" }));
  const s = await orch.run("tarefa", { ui: true });
  expect(s.outcome).toBe("completed");
  expect(spy.text("fake/coder")).not.toContain("design_contract");
  expect(spy.text("fake/reviewer")).not.toContain("This is a UI task");
  const design = report(s.runDir).design as { applied: boolean; diagnostics: { code: string }[] };
  expect(design.applied).toBe(false);
  expect(design.diagnostics.map((d) => d.code)).toContain("unknown_section");
}, 15_000);

test("F42: reviewer de UI sem permissão de leitura falha antes do modelo", async () => {
  const { orch, spy } = await orchFor(projeto({ design: validDesign(), reviewerTools: "grep" }));
  await expect(orch.run("tarefa", { ui: true })).rejects.toThrow(/\.ai\/design\.md/);
  expect(spy.seen.some((s) => s.model === "fake/reviewer")).toBe(false);
}, 15_000);

function uiWorkflow(body: Workflow["phases"][string]["run"]): Workflow {
  return {
    name: "ui-test",
    describe: "teste de workflow ui: true",
    ui: true,
    input: { type: "object", properties: {}, additionalProperties: true },
    initial: "ONE",
    phases: { ONE: { run: body, next: () => "DONE" } },
  };
}

test("F41: workflow ui: true carrega o contrato no contexto do agente", async () => {
  const { orch, spy } = await orchFor(projeto({ design: validDesign() }));
  orch.workflows.register(
    uiWorkflow(async (ctx) => {
      await ctx.agent("main", "tarefa");
      return { ok: true };
    }),
  );
  await orch.runWorkflow("ui-test", {});
  expect(spy.text("fake/coder")).toContain("regra de Restrições");
}, 15_000);

test("F42: worker de UI sem read_paths para .ai/design.md falha no spawn, antes do modelo", async () => {
  const { orch, spy } = await orchFor(
    projeto({
      design: validDesign(),
      workers:
        '[workers.reader]\nbase = "reader"\nread_paths = ["src/**"]\ntools = ["read_file"]\n',
    }),
  );
  let error = "";
  orch.workflows.register(
    uiWorkflow(async (ctx) => {
      try {
        await ctx.worker("reader", "x");
      } catch (e) {
        error = String(e);
      }
      return { ok: true };
    }),
  );
  await orch.runWorkflow("ui-test", {});
  expect(error).toContain(".ai/design.md");
  expect(spy.seen).toHaveLength(0);
}, 15_000);

// ---------- SPEC-0013 Q23 ----------

test("Q23.1: o prompt do reviewer contém o diff calculado", async () => {
  const dir = projeto();
  const git = (...args: string[]) =>
    Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir });
  writeFileSync(join(dir, "soma.ts"), "export const soma = 1;\n");
  git("init", "-q");
  git("add", "soma.ts");
  git("commit", "-qm", "base");
  writeFileSync(join(dir, "soma.ts"), "export const soma = 2; // marcador-q23\n");
  const { orch, spy } = await orchFor(dir);
  await orch.run("tarefa");
  const rev = spy.seen.find((s) => s.model === "fake/reviewer");
  const prompt = JSON.stringify(rev?.messages[1] ?? "");
  // Arquivos novos (perfis, config.toml) também entram no --stat e alargam a coluna.
  expect(prompt).toMatch(/soma\.ts +\| +2 \+-/);
  expect(prompt).toContain("marcador-q23");
}, 15_000);

test("P2 (C3): <design_contract> fica antes do breakpoint do <run_context> e entra no cache", async () => {
  const { orch, spy } = await orchFor(projeto({ design: validDesign() }));
  await orch.run("tarefa", { ui: true });
  const messages = spy.seen[0]?.messages ?? [];
  const user = String(messages.find((m) => m.role === "user")?.content ?? "");
  const design = user.indexOf("<design_contract");
  expect(design).toBeGreaterThanOrEqual(0);
  expect(design).toBeLessThan(user.indexOf("<run_context>"));
  expect(design).toBeLessThan(stablePrefixEnd(user));
  // no fio, a parte marcada com cache_control (a estável) leva o contrato
  const wire = wireMessages(messages, "claude-sonnet-5");
  const parts = wire.find((m) => m.role === "user")?.content as ContentPart[];
  const cached = parts.find((p) => p.type === "text" && p.cache_control);
  expect(cached?.type === "text" && cached.text.includes("<design_contract")).toBe(true);
}, 15_000);
