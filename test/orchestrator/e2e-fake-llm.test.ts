import { expect, test } from "bun:test";
// paridade: reference/tests/test_end_to_end_fake_llm.py
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import { LLMClient, type LLMReply, type Message } from "../../src/kernel/llm.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";
import type { Workflow } from "../../src/workflows/types.ts";

function projeto(
  o: {
    models?: string;
    reviewerModel?: string;
    reviewerMaxIter?: number;
    budget?: string;
    gateCmd?: string;
  } = {},
): string {
  const d = mkdtempSync(join(tmpdir(), "hx-e2e-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  writeFileSync(
    join(d, ".ai", "agents", "main.md"),
    "---\nname: main\ndescription: d\ntools: write_file, read_file\n---\nprompt de main\n",
  );
  const revExtra =
    (o.reviewerModel ? `model: ${o.reviewerModel}\n` : "") +
    (o.reviewerMaxIter ? `max_iterations: ${o.reviewerMaxIter}\n` : "");
  writeFileSync(
    join(d, ".ai", "agents", "reviewer.md"),
    `---\nname: reviewer\ndescription: d\ntools: read_file\n${revExtra}---\nprompt de reviewer\n`,
  );
  const models = o.models ?? 'main = "fake/coder"\nreviewer = "fake/reviewer"';
  const budget = o.budget ?? "max_correction_loops = 2";
  const gateCmd = o.gateCmd ?? "test -f feito.txt";
  writeFileSync(
    join(d, "config.toml"),
    `[operations]\nbackend = "local"\n[models]\n${models}\n[budget]\n${budget}\n[validation]\nreview_enabled = true\n[[validation.gates]]\nname = "testes"\ncmd = "${gateCmd}"\n`,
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
  seen: Message[][] = [];
  defaultModel = "fake/coder";
  constructor(private script: LLMReply[]) {}
  async complete(m: Message[], _t: unknown, model: string | null) {
    this.modelsUsed.push(model ?? this.defaultModel);
    this.seen.push([...m]);
    return this.script.shift()!;
  }
}

function orchWith(dir: string, fake: FakeLLM): Promise<Orchestrator> {
  return loadConfig(dir).then((cfg) => {
    const orch = new Orchestrator(cfg, { echo: false });
    orch.llm = fake as never;
    orch.rebuildRegistry();
    return orch;
  });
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
  const orch = await orchWith(dir, fake);
  const s = await orch.run("crie feito.txt");
  expect(s.outcome).toBe("completed");
  expect(s.correctionLoops).toBe(1);
  expect(fake.modelsUsed).toContain("fake/reviewer");
  expect(fake.modelsUsed).toContain("fake/coder");
}, 15_000);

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

test("reviewer='' no config cai no model: do perfil, não manda '' ao proxy (A7)", async () => {
  const dir = projeto({
    models: 'main = "fake/coder"\nreviewer = ""',
    reviewerModel: "fake/reviewer",
    gateCmd: "true",
  });
  const fake = new FakeLLM([reply({ content: "implementei" }), reply({ content: "APROVADO\nok" })]);
  const orch = await orchWith(dir, fake);
  const s = await orch.run("x");
  expect(s.outcome).toBe("completed");
  expect(fake.modelsUsed).toContain("fake/reviewer");
  expect(fake.modelsUsed).not.toContain("");
});

test("Q01.5: runLegacy tem o mesmo desfecho de Q01.1–Q01.4", async () => {
  const cases: Array<{ reason: string; outcome: string; gates: boolean }> = [
    { reason: "max_iterations", outcome: "halted_no_progress", gates: false },
    { reason: "exploration_limit", outcome: "halted_no_progress", gates: false },
    { reason: "interrupted", outcome: "halted_user", gates: false },
    { reason: "completed", outcome: "completed", gates: true },
  ];
  for (const c of cases) {
    const dir = projeto({ gateCmd: "touch gate-rodou.txt" });
    writeFileSync(
      join(dir, "config.toml"),
      readFileSync(join(dir, "config.toml"), "utf8").replace(
        "review_enabled = true",
        "review_enabled = false",
      ),
    );
    const orch = await orchWith(dir, new FakeLLM([]));
    orch.runnerFor = () => ({
      run: async () => ({
        ok: c.reason === "completed",
        output: "",
        iterations: 2,
        reason: c.reason,
      }),
    });
    const legacy = orch as unknown as { runLegacy(task: string): Promise<{ outcome: string }> };
    const s = await legacy.runLegacy("x");
    expect({ reason: c.reason, outcome: s.outcome }).toEqual({
      reason: c.reason,
      outcome: c.outcome,
    });
    expect(existsSync(join(dir, "gate-rodou.txt"))).toBe(c.gates);
  }
});

test("ADR-0031: revisor em max_iterations sem veredito no turno final não aprova — halted_unreviewed", async () => {
  const dir = projeto({ gateCmd: "true", reviewerMaxIter: 1 });
  const fake = new FakeLLM([
    reply({ content: "implementei" }),
    reply({ toolCalls: [tc("r", "read_file", { path: "config.toml" })] }),
    // turno final sem ferramentas (forçado na fase REVIEW): ainda sem APPROVED/REJECTED
    reply({ content: "não consegui concluir" }),
  ]);
  const orch = await orchWith(dir, fake);
  const s = await orch.run("x");
  expect(s.outcome).toBe("halted_unreviewed");
  expect(s.correctionLoops).toBe(0);
  const events = readFileSync(join(s.runDir, "events.jsonl"), "utf8");
  expect(events).toContain('"agent_final_verdict"');
  expect(events).toContain('"review_sem_veredito"');
  expect(events).not.toMatch(/"kind":"review","approved":true/);
});

test("ADR-0031: runLegacy com revisão sem veredito também termina halted_unreviewed, sem CORRECT", async () => {
  const dir = projeto({ gateCmd: "true", reviewerMaxIter: 1 });
  const fake = new FakeLLM([
    reply({ content: "implementei" }),
    reply({ toolCalls: [tc("r", "read_file", { path: "config.toml" })] }),
    reply({ content: "talvez" }),
  ]);
  const orch = await orchWith(dir, fake);
  const legacy = orch as unknown as {
    runLegacy(task: string): Promise<{ outcome: string; correctionLoops: number }>;
  };
  const s = await legacy.runLegacy("x");
  expect(s.outcome).toBe("halted_unreviewed");
  expect(s.correctionLoops).toBe(0);
});

test("Orchestrator.create com observability desligada roda igual ao construtor (B3, B4)", async () => {
  const dir = projeto({ gateCmd: "true" });
  const fake = new FakeLLM([reply({ content: "feito" }), reply({ content: "APROVADO\nok" })]);
  const cfg = await loadConfig(dir);
  const orch = await Orchestrator.create(cfg, { echo: false });
  orch.llm = fake as never;
  orch.rebuildRegistry();
  const s = await orch.run("x");
  expect(s.outcome).toBe("completed");
  // B4 (custo estimado de [prices]) é coberto em test/kernel/llm.test.ts; aqui o FakeLLM devolve custo fixo
  expect(s.spend.usd as number).toBeGreaterThanOrEqual(0);
});

test("Orchestrator.create com memória opt-in registra exporter e tools", async () => {
  const dir = projeto({ gateCmd: "true" });
  writeFileSync(
    join(dir, "config.toml"),
    `${readFileSync(join(dir, "config.toml"), "utf8")}\n[memory]\nenabled = true\nproject = "hx"\n`,
  );
  const orch = await Orchestrator.create(await loadConfig(dir), { echo: false });
  // O registro central de runs (observatório) e o fim da sessão do Claude Code (ADR-0040) assinam
  // todo log; o exporter de memória é o terceiro; o process.json cooperativo (run sem governo), o
  // quarto; a contagem de avisos de exploração do report (RunRecords), o quinto.
  expect(orch.log.subscribers).toHaveLength(5);
  expect(orch.memoryExporter).toBeDefined();
  for (const name of ["memory_search", "memory_handoff_create", "memory_handoff_claim"]) {
    expect(orch.registry.names()).toContain(name);
    expect(orch.registry.get(name)?.mutates).toBe(false);
  }
});

test("Q49.5 memória ligada sem [memory].project: sem exporter nem tools, com memory_skipped", async () => {
  const dir = projeto({ gateCmd: "true" });
  writeFileSync(
    join(dir, "config.toml"),
    `${readFileSync(join(dir, "config.toml"), "utf8")}\n[memory]\nenabled = true\n`,
  );
  const orch = await Orchestrator.create(await loadConfig(dir), { echo: false });
  // Só o registro central de runs, o da sessão do Claude Code, o process.json cooperativo e a
  // contagem de avisos de exploração (RunRecords): sem exporter de memória.
  expect(orch.log.subscribers).toHaveLength(4);
  expect(orch.memoryExporter).toBeUndefined();
  expect(orch.registry.names()).not.toContain("memory_search");
  const events = readFileSync(join(orch.runDir, "events.jsonl"), "utf8");
  expect(events).toContain('"kind":"memory_skipped"');
  expect(events).toContain('"reason":"project_implicit"');
});

test("Q49.4 run completa com o ai-memory fora: desfecho inalterado, falha registrada e registro local", async () => {
  const dir = projeto({ gateCmd: "true" });
  writeFileSync(
    join(dir, "config.toml"),
    `${readFileSync(join(dir, "config.toml"), "utf8")}\n[memory]\nenabled = true\nproject = "hx"\nurl = "http://127.0.0.1:9"\n`,
  );
  const fake = new FakeLLM([reply({ content: "feito" }), reply({ content: "APROVADO\nok" })]);
  const cfg = await loadConfig(dir);
  const orch = await Orchestrator.create(cfg, { echo: false });
  orch.llm = fake as never;
  orch.rebuildRegistry();
  const s = await orch.run("Tarefa de teste");
  await orch.memoryExporter?.waitForPending();
  expect(s.outcome).toBe("completed");
  const events = readFileSync(join(s.runDir, "events.jsonl"), "utf8");
  expect(events.match(/"kind":"memory_export_failed"/g)?.length).toBe(1);
  const records = readFileSync(join(cfg.runsDir, "memory-sessions.jsonl"), "utf8");
  expect(JSON.parse(records.trim())).toMatchObject({
    runId: s.runId,
    outcome: "completed",
    title: "Tarefa de teste",
    handoff: null,
  });
});

test("construtor repassa opts.subscribers ao EventLog (seam de observabilidade)", async () => {
  const dir = projeto({ gateCmd: "true" });
  const seen: string[] = [];
  const spy = (rec: Record<string, unknown>) => {
    seen.push(String(rec.kind));
  };
  const cfg = await loadConfig(dir);
  const orch = new Orchestrator(cfg, { echo: false, subscribers: [spy] });
  orch.llm = new FakeLLM([
    reply({ content: "feito" }),
    reply({ content: "APROVADO\nok" }),
  ]) as never;
  orch.rebuildRegistry();
  await orch.run("x");
  expect(seen).toContain("run_start");
  expect(seen).toContain("run_end");
});

test("runnerFor despacha claude_agent → ClaudeAgentRunner (não o AgentLoop)", async () => {
  const dir = projeto({ gateCmd: "true" });
  const cfg = await loadConfig(dir);
  const orch = await Orchestrator.create(cfg, { echo: false });
  const { ClaudeAgentRunner } = await import("../../src/kernel/runners.ts");
  const r = orch.runnerFor({ ...orch.profiles.main, runtime: "claude_agent" } as never);
  expect(r).toBeInstanceOf(ClaudeAgentRunner);
});

test("rebuildRegistry registra agenticTools + teamTools; runnerFor(runtime:'model') → AgentLoop", async () => {
  const dir = projeto({ gateCmd: "true" });
  const orch = await Orchestrator.create(await loadConfig(dir), { echo: false });
  const { AgentLoop } = await import("../../src/kernel/loop.ts");
  // agenticTools + teamTools landed in the registry (core Task-10 deliverable)
  for (const name of ["run_validation", "commit", "spawn_team"]) {
    expect(orch.registry.names()).toContain(name);
  }
  // dispatch fall-through: a runtime:"model" profile still gets an AgentLoop, not a claude runner
  const r = orch.runnerFor({ ...orch.profiles.main, runtime: "model" } as never);
  expect(r).toBeInstanceOf(AgentLoop);
});

test("ctx.agent lê state.data.context em tempo de chamada (não captura o valor da montagem do Ctx)", async () => {
  // Regressão: `state.data.context` era lido no fechamento de `agent()` via referência
  // fixa capturada na construção do Ctx. Uma fase que reescreve `state.data.context`
  // antes de chamar `ctx.agent(...)` precisa que a MUDANÇA seja repassada como
  // extraContext — não o valor original da montagem do Ctx.
  const dir = projeto({ gateCmd: "true" });
  const seenMessages: Message[][] = [];
  const fake = new FakeLLM([reply({ content: "ok" })]);
  const originalComplete = fake.complete.bind(fake);
  fake.complete = async (m: Message[], t: unknown, model: string | null) => {
    seenMessages.push(m);
    return originalComplete(m, t, model);
  };
  const orch = await orchWith(dir, fake);
  const workflow: Workflow = {
    name: "mutate-context-test",
    describe: "Regressão: contexto mutado deve chegar ao agent()",
    input: { type: "object", properties: {}, additionalProperties: true },
    initial: "MUTATE",
    phases: {
      MUTATE: {
        async run(ctx) {
          ctx.state.data.context = "<contexto_mutado>marca-de-regressao</contexto_mutado>";
          await ctx.agent("main", "tarefa");
          return { ok: true };
        },
        next() {
          return "DONE";
        },
      },
    },
  };
  orch.workflows.register(workflow);
  await orch.runWorkflow("mutate-context-test", {});
  expect(seenMessages).toHaveLength(1);
  const userMessage = seenMessages[0]?.find((m) => m.role === "user");
  expect(String(userMessage?.content)).toContain("marca-de-regressao");
});

test("escalonamento de modelo: 1x, zera o contador, depois halted_max_corrections", async () => {
  const dir = projeto({
    models: 'main = "fake/coder"\nstrong = "fake/strong"\nreviewer = "fake/reviewer"',
    budget: "max_correction_loops = 0\nmax_model_escalations = 1",
    gateCmd: "false",
  });
  const fake = new FakeLLM([reply({ content: "impl" }), reply({ content: "impl2" })]);
  const orch = await orchWith(dir, fake);
  const s = await orch.run("x");
  expect(s.outcome).toBe("halted_max_corrections");
  expect(s.escalations).toBe(1);
  expect(fake.modelsUsed).toContain("fake/strong");
});

// Run finance-plan 20261009T020223-07b085: sem `models.strong` o "escalonamento" zerava o
// contador e repetia a rodada com o MESMO modelo (5 rejeições até o operador parar).
for (const [caso, models] of [
  ["sem models.strong", 'main = "fake/coder"\nreviewer = "fake/reviewer"'],
  [
    "strong igual ao main",
    'main = "fake/coder"\nstrong = "fake/coder"\nreviewer = "fake/reviewer"',
  ],
] as const) {
  test(`escalonamento ${caso}: não repete a rodada — halted_max_corrections`, async () => {
    const dir = projeto({
      models,
      budget: "max_correction_loops = 0\nmax_model_escalations = 1",
      gateCmd: "false",
    });
    const fake = new FakeLLM([reply({ content: "impl" }), reply({ content: "impl2" })]);
    const orch = await orchWith(dir, fake);
    const kinds: Record<string, unknown>[] = [];
    orch.log.subscribe((e) => {
      kinds.push(e);
    });
    const s = await orch.run("x");
    expect(s.outcome).toBe("halted_max_corrections");
    expect(s.escalations).toBe(0);
    expect(fake.modelsUsed).toEqual(["fake/coder"]);
    expect(kinds.find((e) => e.kind === "escalation_skipped")).toMatchObject({
      reason: "no_stronger_model",
    });
  });
}

// SPEC-0013 Q10: eager skills ausentes avisam uma vez; strict_eager aborta antes do LLM.
function projetoEager(strict: boolean): string {
  const dir = projeto({ gateCmd: "true" });
  writeFileSync(
    join(dir, ".ai", "agents", "main.md"),
    "---\nname: main\ndescription: d\ntools: write_file, read_file\neager_skills: inexistente\n---\nprompt de main\n",
  );
  if (strict) {
    const cfg = readFileSync(join(dir, "config.toml"), "utf8");
    writeFileSync(join(dir, "config.toml"), `${cfg}[skills]\nstrict_eager = true\n`);
  }
  return dir;
}

test("Q10.2: eager_skill_missing sai uma vez por run, antes da primeira fase", async () => {
  const dir = projetoEager(false);
  const fake = new FakeLLM([
    reply({ content: "implementei" }),
    reply({ content: "APROVADO\nok" }),
    reply({ content: "APROVADO\nok" }),
  ]);
  const orch = await orchWith(dir, fake);
  const s = await orch.run("x");
  const kinds = readFileSync(join(s.runDir, "events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => String((JSON.parse(l) as { kind: unknown }).kind));
  expect(kinds.filter((k) => k === "eager_skill_missing")).toHaveLength(1);
  expect(kinds.indexOf("phase_done")).toBeGreaterThan(-1);
  expect(kinds.indexOf("eager_skill_missing")).toBeLessThan(kinds.indexOf("workflow_start"));
});

test("Q10.3: strict_eager = true aborta com failureClass config e 0 chamadas de LLM", async () => {
  const dir = projetoEager(true);
  const fake = new FakeLLM([reply({ content: "nunca" })]);
  const orch = await orchWith(dir, fake);
  const s = await orch.run("x");
  expect(s.failureClass).toBe("config");
  expect(s.outcome).not.toBe("completed");
  expect(fake.modelsUsed).toHaveLength(0);
  expect(existsSync(join(s.runDir, "report.json"))).toBe(true);
});

test("Q06.16: report.json de run no runtime model traz spend.usdEquivalent > 0 igual a usd", async () => {
  const dir = projeto({ gateCmd: "true" });
  const fake = new FakeLLM([reply({ content: "feito" }), reply({ content: "APROVADO\nok" })]);
  const orch = await orchWith(dir, fake);
  const s = await orch.run("x");
  const report = JSON.parse(readFileSync(join(s.runDir, "report.json"), "utf8")) as {
    spend: Record<string, number>;
  };
  expect(report.spend.usdEquivalent).toBeGreaterThan(0);
  expect(report.spend.usdEquivalent).toBeCloseTo(report.spend.usd as number, 9);
  expect(report.spend.usdSubscription).toBe(0);
  const state = JSON.parse(readFileSync(join(s.runDir, "state.json"), "utf8")) as {
    spend: Record<string, number>;
  };
  expect(state.spend.usdEquivalent).toBeCloseTo(report.spend.usdEquivalent as number, 9);
});

test("emenda ADR-0007: todo report.json traz exploration com o modo do run", async () => {
  const dir = projeto({ gateCmd: "true" });
  const fake = new FakeLLM([reply({ content: "feito" }), reply({ content: "APROVADO\nok" })]);
  const orch = await orchWith(dir, fake);
  const s = await orch.run("x");
  const report = JSON.parse(readFileSync(join(s.runDir, "report.json"), "utf8"));
  expect(report.exploration).toEqual({
    mode: "tool_result",
    nudges: 0,
    limitReached: false,
    readsAfterFirstNudge: null,
  });
});

// SPEC-0013 Q54: sem sink, `llm_retry`/`model_fallback`/`cost_unknown` nunca saíam do LLMClient
// (nenhum dos três aparece nos events.jsonl dos runs do observatório).
test("Q54.1: eventos do LLMClient chegam ao EventLog do run", async () => {
  const seen: Record<string, unknown>[] = [];
  const cfg = await loadConfig(projeto());
  const orch = new Orchestrator(cfg, { echo: false, subscribers: [(e) => seen.push(e)] });
  expect(orch.llm).toBeInstanceOf(LLMClient);
  (orch.llm as LLMClient).onEvent?.("model_fallback", { from: "a", to: "b", status: 400 });
  expect(seen.find((e) => e.kind === "model_fallback")).toMatchObject({ from: "a", to: "b" });
});

// SPEC-0013 Q57.1: implementador que esgota max_iterations depois de escrever não perde o
// trabalho — os portões rodam sobre o que existe (verde → REVIEW; vermelho → CORRECT).
function projetoGit(): string {
  const dir = projeto();
  const main = join(dir, ".ai", "agents", "main.md");
  writeFileSync(
    main,
    readFileSync(main, "utf8").replace("---\nprompt", "max_iterations: 2\n---\nprompt"),
  );
  Bun.spawnSync(["git", "init", "-q"], { cwd: dir });
  writeFileSync(join(dir, ".gitignore"), ".hx/\n.ai/\n");
  return dir;
}

test("Q57.1: max_iterations com arquivo escrito e portão verde segue para REVIEW", async () => {
  const dir = projetoGit();
  const fake = new FakeLLM([
    reply({ toolCalls: [tc("1", "write_file", { path: "feito.txt", content: "ok" })] }),
    reply({ toolCalls: [tc("2", "read_file", { path: "feito.txt" })] }),
    reply({ content: "APPROVED\nok" }),
  ]);
  const orch = await orchWith(dir, fake);
  const s = await orch.run("crie feito.txt");
  expect(s.outcome).toBe("completed");
  expect(s.correctionLoops).toBe(0);
  expect(fake.modelsUsed).toContain("fake/reviewer");
}, 15_000);

test("Q57.1: max_iterations com arquivo escrito e portão vermelho vai ao CORRECT", async () => {
  const dir = projetoGit();
  const fake = new FakeLLM([
    reply({ toolCalls: [tc("1", "write_file", { path: "errado.txt", content: "x" })] }),
    reply({ toolCalls: [tc("2", "read_file", { path: "errado.txt" })] }),
    reply({ toolCalls: [tc("3", "write_file", { path: "feito.txt", content: "ok" })] }),
    reply({ content: "corrigido" }),
    reply({ content: "APPROVED\nok" }),
  ]);
  const orch = await orchWith(dir, fake);
  const s = await orch.run("crie feito.txt");
  expect(s.outcome).toBe("completed");
  expect(s.correctionLoops).toBe(1);
}, 15_000);

test("Q57.3: o revisor recebe a lista de arquivos novos (seção New untracked files)", async () => {
  const dir = projetoGit();
  const fake = new FakeLLM([
    reply({ toolCalls: [tc("1", "write_file", { path: "feito.txt", content: "ok" })] }),
    reply({ toolCalls: [tc("2", "write_file", { path: "test/scratch.test.ts", content: "x" })] }),
    reply({ content: "APPROVED\nok" }),
  ]);
  const orch = await orchWith(dir, fake);
  const s = await orch.run("crie feito.txt");
  expect(s.outcome).toBe("completed");
  const review = fake.seen[fake.modelsUsed.indexOf("fake/reviewer")] ?? [];
  const text = review.map((m) => String(m.content)).join("\n");
  expect(text).toContain("## New untracked files");
  expect(text).toContain("- test/scratch.test.ts");
  expect(text).toContain("- feito.txt");
  const ev = readFileSync(join(orch.runDir, "events.jsonl"), "utf8");
  expect(ev).toContain('"stray_file_suspect"');
}, 15_000);
