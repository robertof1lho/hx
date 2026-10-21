// ADR-0043 (runs finance-plan 02bffc/0cf6b3, 2026-10-13): a revisão do `implement` sai por
// critério com evidência (ledger), a re-revisão confirma primeiro o que falhava contra o diff
// desde a revisão anterior, as rodadas seguem enquanto o conjunto que falha encolhe e, com o
// revisor servido pela família do implementador, aprovar exige um segundo juiz de outra família.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import type { LLMReply, Message } from "../../src/kernel/llm.ts";
import type { TraceContext } from "../../src/kernel/llm.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";

const hasGit = Bun.which("git") !== null;
const ADR = "docs/adr/ADR-0001-decisao.md";

function projeto(o: { budget?: string; models?: string } = {}) {
  const d = mkdtempSync(join(tmpdir(), "hx-ledger-e2e-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  mkdirSync(join(d, "docs", "adr"), { recursive: true });
  writeFileSync(join(d, ADR), "# ADR-0001\nvelho\n");
  writeFileSync(
    join(d, ".ai", "agents", "main.md"),
    "---\nname: main\ndescription: d\ntools: write_file, read_file\n---\nprompt de main\n",
  );
  writeFileSync(
    join(d, ".ai", "agents", "reviewer.md"),
    "---\nname: reviewer\ndescription: d\ntools: read_file\navoid_family: implementer\n---\nprompt de reviewer\n",
  );
  const models = o.models ?? 'main = "fake/coder"\nreviewer = "fake/reviewer"';
  writeFileSync(
    join(d, "config.toml"),
    `[operations]\nbackend = "local"\n[models]\n${models}\n[budget]\n${o.budget ?? "max_correction_loops = 1"}\n[validation]\nreview_enabled = true\n[[validation.gates]]\nname = "ok"\ncmd = "true"\n[permissions]\nmode = "auto"\n`,
  );
  Bun.spawnSync(["git", "init", "-q"], { cwd: d });
  return d;
}

const reply = (o: Partial<LLMReply>): LLMReply => ({
  content: null,
  toolCalls: [],
  raw: null,
  usage: { inputTokens: 10, outputTokens: 10, costUsd: 0 },
  provider: null,
  ...o,
});
const write = (id: string, path: string) =>
  reply({
    toolCalls: [{ id, name: "write_file", arguments: JSON.stringify({ path, content: id }) }],
  });

const IDS = ["C1", "C2", "C3", "C4"];

/** Resposta do revisor com ledger: `failing` reprovados com evidência, o resto atendido. */
function ledger(failing: string[], o: { evidence?: string; ids?: string[] } = {}): string {
  const lines = (o.ids ?? IDS).map((id) =>
    JSON.stringify(
      failing.includes(id)
        ? { id, verdict: "unmet", evidence: o.evidence ?? `src/${id.toLowerCase()}.ts:7 falta` }
        : { id, verdict: "met", evidence: "feito.txt:1" },
    ),
  );
  const first = failing.length ? "REJECTED" : "APPROVED";
  return `${first}\n## Especificação\nnotas\n\`\`\`criteria\n${lines.join("\n")}\n\`\`\`\n`;
}

/** LLM por agente: o revisor segue `reviews` (por modelo pedido); o `main` escreve um arquivo por rodada. */
class PorAgente {
  defaultModel = "fake/coder";
  mainCalls: Message[][] = [];
  reviewerCalls: { model: string | null; messages: Message[] }[] = [];
  /** Modelo pedido → fila de respostas do revisor. `*` vale para qualquer modelo. */
  reviews: Record<string, string[]>;
  /** Modelo do revisor que o "proxy" serve degradado (emite `model_family_degraded`). */
  degradeFor: string | null = null;
  onDegraded: ((model: string) => void) | null = null;
  unavailableModels = new Set<string>();
  private round = 0;
  private turn = 0;
  constructor(
    reviews: Record<string, string[]>,
    private readonly main?: LLMReply[],
  ) {
    this.reviews = reviews;
  }
  unavailable(model: string): boolean {
    return this.unavailableModels.has(model);
  }
  async complete(
    m: Message[],
    _tools?: unknown,
    model?: string | null,
    _chunk?: unknown,
    trace?: TraceContext,
  ): Promise<LLMReply> {
    const system = String(m.find((x) => x.role === "system")?.content ?? "");
    if (system.includes("prompt de reviewer")) {
      this.reviewerCalls.push({ model: model ?? null, messages: structuredClone(m) });
      if (model && model === this.degradeFor) this.onDegraded?.(String(trace?.agent ?? ""));
      const queue = this.reviews[model ?? ""] ?? this.reviews["*"] ?? [];
      return reply({ content: queue.shift() ?? "APPROVED\nok" });
    }
    this.mainCalls.push(structuredClone(m));
    if (this.main) return this.main.shift() ?? reply({ content: "fim" });
    // roteiro padrão: cada rodada escreve um arquivo novo e termina
    this.turn += 1;
    if (this.turn % 2 === 1) {
      this.round += 1;
      return write(`w${this.round}`, this.round === 1 ? "feito.txt" : `r${this.round}.txt`);
    }
    return reply({ content: `rodada ${this.round}` });
  }
}

async function orch(dir: string, llm: PorAgente) {
  const o = new Orchestrator(await loadConfig(dir), { echo: false });
  o.llm = llm as never;
  o.rebuildRegistry();
  const events: Record<string, unknown>[] = [];
  o.log.subscribers.push((r) => events.push(r));
  llm.onDegraded = (agent) =>
    o.log.emit("model_family_degraded", {
      agent,
      requested: "gpt-5.6-terra",
      model: "claude-opus-5-5",
      family: "anthropic",
      reason: "no_other_family_available",
    });
  return { o, events };
}

const userText = (m: Message[]) =>
  m
    .filter((x) => x.role === "user")
    .map((x) => String(x.content))
    .join("\n");

test.skipIf(!hasGit)(
  "R1/R2: ledger gravado por rodada; a 2ª revisão recebe o ledger anterior e o diff desde a 1ª",
  async () => {
    const dir = projeto();
    const llm = new PorAgente({ "*": [ledger(["C2"]), ledger([])] });
    const { o, events } = await orch(dir, llm);
    const s = await o.run("Implemente feito.txt.");
    expect(s.outcome).toBe("completed");
    expect(s.correctionLoops).toBe(1);
    // persistido no state.json (sobrevive ao hx resume)
    const state = JSON.parse(readFileSync(join(s.runDir, "state.json"), "utf8"));
    const led = state.data.reviewLedger;
    expect(led.rounds.map((r: { failing: string[] }) => r.failing)).toEqual([["C2"], []]);
    expect(led.criteria.C2.map((h: { verdict: string }) => h.verdict)).toEqual(["unmet", "met"]);
    expect(led.criteria.C2[0].evidence).toBe("src/c2.ts:7 falta");
    expect(events.filter((e) => e.kind === "review_ledger")).toHaveLength(2);
    expect(events.find((e) => e.kind === "review_ledger")).toMatchObject({
      round: 1,
      total: 4,
      failing: ["C2"],
      oldest: { id: "C2", rounds: 1 },
    });
    // 1ª revisão: sem bloco de re-revisão
    expect(userText(llm.reviewerCalls[0]?.messages ?? [])).not.toContain("## Re-review");
    // 2ª: ledger anterior (falhando primeiro) e o diff desde a 1ª — só o arquivo do CORRECT
    const second = userText(llm.reviewerCalls[1]?.messages ?? []);
    expect(second).toContain("## Re-review (review 2 of this task)");
    expect(second).toContain("- C2: unmet (failing since review 1): src/c2.ts:7 falta");
    const delta = second.slice(
      second.indexOf("### Diff since the previous review"),
      second.indexOf("Re-review steps"),
    );
    expect(delta).toContain("r2.txt");
    expect(delta).not.toContain("feito.txt");
    // handoff do CORRECT: critério que falha, há quantas revisões, evidência
    const correct = userText(
      llm.mainCalls.find((m) => JSON.stringify(m).includes("Correction steps")) ?? [],
    );
    expect(correct).toContain("## Failing criteria");
    expect(correct).toContain("- C2 (unmet, failing for 1 review): src/c2.ts:7 falta");
  },
  30_000,
);

test.skipIf(!hasGit)(
  "R1: reprovação sem evidência pede UMA correção ao revisor; segue sem evidência → conta como atendido",
  async () => {
    const dir = projeto();
    const semEvidencia = ledger(["C1"], { evidence: "acho que falta algo" });
    const llm = new PorAgente({ "*": [semEvidencia, semEvidencia, ledger(["C1"])] });
    const { o, events } = await orch(dir, llm);
    const s = await o.run("Implemente feito.txt.");
    expect(s.outcome).toBe("completed");
    expect(s.correctionLoops).toBe(0);
    expect(llm.reviewerCalls).toHaveLength(2);
    expect(userText(llm.reviewerCalls[1]?.messages ?? [])).toContain(
      "these lines are unmet or partial without a file:line in `evidence`: C1",
    );
    expect(events.find((e) => e.kind === "review_invalid_rejection")).toMatchObject({
      criteria: ["C1"],
      reason: "unevidenced",
    });
  },
  30_000,
);

test.skipIf(!hasGit)(
  "R1: a correção do revisor com evidência vale como reprovação normal",
  async () => {
    const dir = projeto();
    const semEvidencia = ledger(["C1"], { evidence: "falta" });
    const llm = new PorAgente({ "*": [semEvidencia, ledger(["C1"]), ledger([])] });
    const { o, events } = await orch(dir, llm);
    const s = await o.run("Implemente feito.txt.");
    expect(s.outcome).toBe("completed");
    expect(s.correctionLoops).toBe(1);
    expect(events.some((e) => e.kind === "review_invalid_rejection")).toBe(false);
  },
  30_000,
);

test.skipIf(!hasGit)(
  "R3: conjunto que encolhe 3→2→1→0 roda 3 correções e conclui, acima de max_correction_loops",
  async () => {
    const dir = projeto({ budget: "max_correction_loops = 1" });
    const llm = new PorAgente({
      "*": [ledger(["C1", "C2", "C3"]), ledger(["C1", "C2"]), ledger(["C1"]), ledger([])],
    });
    const { o } = await orch(dir, llm);
    const s = await o.run("Implemente feito.txt.");
    expect(s.outcome).toBe("completed");
    expect(s.correctionLoops).toBe(3);
    expect(llm.reviewerCalls).toHaveLength(4);
  },
  30_000,
);

test.skipIf(!hasGit)(
  "R3: o mesmo conjunto em duas revisões seguidas para em halted_no_progress, com o critério e a rodada",
  async () => {
    const dir = projeto({ budget: "max_correction_loops = 5" });
    const llm = new PorAgente({ "*": [ledger(["C1"]), ledger(["C1"]), ledger(["C1"])] });
    const { o, events } = await orch(dir, llm);
    const s = await o.run("Implemente feito.txt.");
    expect(s.outcome).toBe("halted_no_progress");
    expect(s.correctionLoops).toBe(1);
    expect(llm.reviewerCalls).toHaveLength(2);
    expect(s.noProgress?.failing).toEqual(["C1"]);
    expect(s.noProgress?.reason).toContain("C1 (desde a revisão 1)");
    const report = JSON.parse(readFileSync(join(s.runDir, "report.json"), "utf8"));
    expect(report.noProgress.failing).toEqual(["C1"]);
    expect(events.some((e) => e.kind === "review_stalled")).toBe(true);
    // sem models.strong: a parada não escala
    expect(events.find((e) => e.kind === "escalation_skipped")).toMatchObject({
      reason: "no_stronger_model",
    });
  },
  30_000,
);

test.skipIf(!hasGit)(
  "R3: com models.strong, a 1ª parada escala; a 2ª para em halted_no_progress",
  async () => {
    const dir = projeto({
      budget: "max_correction_loops = 5",
      models: 'main = "fake/coder"\nstrong = "fake/strong"\nreviewer = "fake/reviewer"',
    });
    const llm = new PorAgente({ "*": [ledger(["C1"]), ledger(["C1"]), ledger(["C1"])] });
    const { o, events } = await orch(dir, llm);
    const s = await o.run("Implemente feito.txt.");
    expect(s.outcome).toBe("halted_no_progress");
    expect(s.escalations).toBe(1);
    expect(llm.reviewerCalls).toHaveLength(3);
    expect(events.find((e) => e.kind === "escalate_model")).toMatchObject({
      model: "fake/strong",
      why: "stall",
    });
  },
  30_000,
);

test.skipIf(!hasGit)(
  "R3: teto de segurança max_review_rounds para mesmo com progresso",
  async () => {
    const dir = projeto({ budget: "max_correction_loops = 1\nmax_review_rounds = 2" });
    const llm = new PorAgente({
      "*": [ledger(["C1", "C2", "C3", "C4"]), ledger(["C1", "C2", "C3"]), ledger(["C1", "C2"])],
    });
    const { o, events } = await orch(dir, llm);
    const s = await o.run("Implemente feito.txt.");
    expect(s.outcome).toBe("halted_max_corrections");
    expect(s.correctionLoops).toBe(2);
    expect(events.find((e) => e.kind === "correction_cap")).toMatchObject({ rounds: 2, cap: 2 });
  },
  30_000,
);

test.skipIf(!hasGit)(
  "R3: com bloqueio repetido, halted_needs_authority vence a regra de progresso",
  async () => {
    const dir = projeto({ budget: "max_correction_loops = 5" });
    const llm = new PorAgente({ "*": [ledger(["C1"], { evidence: `${ADR}:1 desatualizado` })] }, [
      write("i1", ADR),
      write("i2", "feito.txt"),
      reply({ content: "implementei; o ADR foi bloqueado" }),
      write("c1", ADR),
      reply({ content: "não consegui alterar o ADR" }),
    ]);
    llm.reviews["*"]?.push(ledger(["C1"], { evidence: `${ADR}:1 desatualizado` }));
    const { o } = await orch(dir, llm);
    const s = await o.run(`Implemente feito.txt e atualize ${ADR}.`);
    expect(s.outcome).toBe("halted_needs_authority");
    expect(s.correctionLoops).toBe(1);
    expect(s.needsAuthority?.targets).toEqual([ADR]);
  },
  30_000,
);

// ---------- R4: painel de dois juízes ----------

const PANEL_MODELS =
  'main = "claude-sonnet-5-5"\nreviewer = "gpt-5.6-terra"\nfamily_guard = "prefer"';

test.skipIf(!hasGit)(
  "R4: revisão degradada + gemini aprova → os dois aprovam, review_panel no evento e no report",
  async () => {
    const dir = projeto({ models: PANEL_MODELS });
    const llm = new PorAgente({ "gpt-5.6-terra": [ledger([])], "gemini-3-flash": [ledger([])] });
    llm.degradeFor = "gpt-5.6-terra";
    const { o, events } = await orch(dir, llm);
    const s = await o.run("Implemente feito.txt.");
    expect(s.outcome).toBe("completed");
    expect(llm.reviewerCalls.map((c) => c.model)).toEqual(["gpt-5.6-terra", "gemini-3-flash"]);
    expect(events.find((e) => e.kind === "review_panel")).toMatchObject({
      judges: ["claude-opus-5-5", "gemini-3-flash"],
      verdicts: ["approved", "approved"],
      approved: true,
    });
    const report = JSON.parse(readFileSync(join(s.runDir, "report.json"), "utf8"));
    expect(report.reviewPanels).toEqual([
      {
        round: 1,
        judges: ["claude-opus-5-5", "gemini-3-flash"],
        verdicts: ["approved", "approved"],
      },
    ]);
  },
  30_000,
);

test.skipIf(!hasGit)(
  "R4: revisão degradada aprova, gemini reprova com evidência → reprovado; o CORRECT vê a evidência do gemini",
  async () => {
    const dir = projeto({ models: PANEL_MODELS });
    const llm = new PorAgente({
      "gpt-5.6-terra": [ledger([]), ledger([])],
      "gemini-3-flash": [ledger(["C3"]), ledger([])],
    });
    llm.degradeFor = "gpt-5.6-terra";
    const { o, events } = await orch(dir, llm);
    const s = await o.run("Implemente feito.txt.");
    expect(s.outcome).toBe("completed");
    expect(s.correctionLoops).toBe(1);
    expect(events.find((e) => e.kind === "review_panel")).toMatchObject({
      verdicts: ["approved", "rejected"],
      approved: false,
    });
    const correct = userText(
      llm.mainCalls.find((m) => JSON.stringify(m).includes("Correction steps")) ?? [],
    );
    expect(correct).toContain(
      "- C3 (unmet, failing for 1 review): [gemini-3-flash] src/c3.ts:7 falta",
    );
    expect(correct).toContain("### Juiz gemini-3-flash");
  },
  30_000,
);

test.skipIf(!hasGit)(
  "R4: revisor de outra família (sem degradação) → painel desligado, um juiz só",
  async () => {
    const dir = projeto({ models: PANEL_MODELS });
    const llm = new PorAgente({
      "gpt-5.6-terra": [ledger([])],
      "gemini-3-flash": [ledger(["C1"])],
    });
    const { o, events } = await orch(dir, llm);
    const s = await o.run("Implemente feito.txt.");
    expect(s.outcome).toBe("completed");
    expect(llm.reviewerCalls.map((c) => c.model)).toEqual(["gpt-5.6-terra"]);
    expect(events.some((e) => e.kind === "review_panel")).toBe(false);
    expect(s.reviewPanels).toBeUndefined();
  },
  30_000,
);

test.skipIf(!hasGit)(
  "R4: degradada e sem modelo de outra família disponível → revisão degradada única, com aviso",
  async () => {
    const dir = projeto({ models: PANEL_MODELS });
    const llm = new PorAgente({
      "gpt-5.6-terra": [ledger([])],
      "gemini-3-flash": [ledger(["C1"])],
    });
    llm.degradeFor = "gpt-5.6-terra";
    llm.unavailableModels.add("gemini-3-flash");
    const { o, events } = await orch(dir, llm);
    const s = await o.run("Implemente feito.txt.");
    expect(s.outcome).toBe("completed");
    expect(llm.reviewerCalls.map((c) => c.model)).toEqual(["gpt-5.6-terra"]);
    expect(events.find((e) => e.kind === "review_panel_unavailable")).toMatchObject({
      degraded: "claude-opus-5-5",
      skipped: [{ model: "gemini-3-flash", reason: "unavailable" }],
    });
    // o aviso `model_family_degraded` → report segue com o LLMClient (run-records-family.test.ts)
    expect(s.reviewPanels).toBeUndefined();
  },
  30_000,
);

test.skipIf(!hasGit)(
  "R4: panel_reviewer = [] desliga o painel mesmo degradado",
  async () => {
    const dir = projeto({ models: `${PANEL_MODELS}\npanel_reviewer = []` });
    const llm = new PorAgente({ "gpt-5.6-terra": [ledger([])] });
    llm.degradeFor = "gpt-5.6-terra";
    const { o, events } = await orch(dir, llm);
    const s = await o.run("Implemente feito.txt.");
    expect(s.outcome).toBe("completed");
    expect(llm.reviewerCalls).toHaveLength(1);
    expect(events.some((e) => e.kind === "review_panel")).toBe(false);
  },
  30_000,
);

test.skipIf(!hasGit)(
  "R4 (auditoria p1): o revisor recebe AGENTS.md e CONTEXT.md antes do <run_context> e do diff",
  async () => {
    const dir = projeto();
    writeFileSync(join(dir, "AGENTS.md"), "# Regras\nREGRA-DO-PROJETO-XYZ\n");
    writeFileSync(join(dir, ".ai", "CONTEXT.md"), "# Glossário\nTERMO-DO-DOMINIO-XYZ\n");
    const llm = new PorAgente({ "*": [ledger([])] });
    const { o } = await orch(dir, llm);
    const s = await o.run("Implemente feito.txt.");
    expect(s.outcome).toBe("completed");
    const text = userText(llm.reviewerCalls[0]?.messages ?? []);
    const inst = text.indexOf("<project_instructions>");
    const ctx = text.indexOf("<project_context>");
    const run = text.indexOf("<run_context>");
    const diff = text.indexOf("## Current repository diff");
    expect(text).toContain("REGRA-DO-PROJETO-XYZ");
    expect(text).toContain("TERMO-DO-DOMINIO-XYZ");
    expect(inst).toBeGreaterThanOrEqual(0);
    expect(ctx).toBeGreaterThan(inst);
    expect(run).toBeGreaterThan(ctx);
    expect(diff).toBeGreaterThan(run);
  },
  30_000,
);
