// Etapas do run (aba "etapas" da TUI): uma por fase de workflow ou, sem fases, uma por delegação;
// cada uma com o que aconteceu na sua janela e o que ela decidiu (portões, revisão, laço, próxima).
import { describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRunCache } from "../src/sources/run-cache.ts";
import { applyStepLine, finishSteps, freshStepsState, parseGates, readSteps } from "../src/sources/steps.ts";

const T0 = 1_791_000_000;
let seq = 0;
const ev = (dt: number, kind: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ ts: T0 + dt, runId: "r", seq: ++seq, kind, ...extra });

function steps(lines: string[], opts: { running: boolean; currentPhase?: string | null } = { running: false }) {
  const st = freshStepsState();
  for (const l of lines) applyStepLine(st, l);
  return finishSteps(st, opts);
}

/** IMPLEMENT → VALIDATE ✗ → CORRECT → VALIDATE ✓ → REVIEW (painel + ledger). */
const CORRECAO = [
  ev(0, "run_start", { task: "x" }),
  ev(1, "agent_start", { agent: "main", depth: 0 }),
  ev(10, "llm_call", { agent: "main", model: "claude-opus-5-5", inTokens: 1000, outTokens: 100, usd: 0.5 }),
  ev(11, "tool_call", { agent: "main", tool: "write_file", result: "ok" }),
  ev(12, "tool_call", { agent: "main", tool: "run_command", result: "BLOCKED: rm -rf fora da allowlist" }),
  ev(20, "phase_done", { workflow: "implement", phase: "IMPLEMENT", next: "VALIDATE", ok: true }),
  ev(25, "validation", {
    summary: "tipos=ok | testes=FALHOU | wiki=skip",
    passed: false,
    firstFailure: { gate: "testes", excerpt: "(fail) setup > menu\nExpected: 3\nReceived: 2\nmais uma" },
  }),
  ev(25, "phase_done", { workflow: "implement", phase: "VALIDATE", next: "CORRECT", ok: false }),
  ev(26, "correction_loop", { n: 1 }),
  ev(40, "llm_call", { agent: "main", model: "claude-opus-5-5", inTokens: 500, outTokens: 50, usd: 0.25 }),
  ev(50, "phase_done", { workflow: "implement", phase: "CORRECT", next: "VALIDATE", ok: true }),
  ev(55, "validation", { summary: "tipos=ok | testes=ok", passed: true }),
  ev(55, "phase_done", { workflow: "implement", phase: "VALIDATE", next: "REVIEW", ok: true }),
  ev(60, "llm_call", { agent: "reviewer", model: "gpt-5.5", usd: 0.1 }),
  ev(70, "review_panel", { judges: ["gpt-5.5", "gemini-3-pro"], verdicts: ["approved", "rejected"], approved: true }),
  ev(70, "review_ledger", { total: 7, failing: [], approved: true }),
  ev(70, "review", { approved: true, notes: "APROVADO" }),
  ev(71, "phase_done", { workflow: "implement", phase: "REVIEW", next: "DONE", ok: true }),
];

describe("etapas de workflow", () => {
  const s = steps(CORRECAO);

  test("uma por fase, na ordem, com duração desde o fim da anterior", () => {
    expect(s.map((x) => `${x.index}:${x.name}:${x.status}`)).toEqual([
      "1:IMPLEMENT:ok",
      "2:VALIDATE:failed",
      "3:CORRECT:ok",
      "4:VALIDATE:ok",
      "5:REVIEW:ok",
    ]);
    expect(s[0]?.durationMs).toBe(20_000);
    expect(s[1]?.durationMs).toBe(5_000);
    expect(s[4]?.next).toBe("DONE");
  });

  test("IMPLEMENT soma chamadas, tokens, custo e o primeiro erro", () => {
    const impl = s[0];
    expect(impl?.agents).toEqual(["main"]);
    expect(impl?.models).toEqual(["claude-opus-5-5"]);
    expect(impl?.llmCalls).toBe(1);
    expect(impl?.toolCalls).toBe(2);
    expect(impl?.inTokens).toBe(1000);
    expect(impl?.usd).toBe(0.5);
    expect(impl?.errors).toBe(1);
    expect(impl?.firstError).toBe("run_command: BLOCKED: rm -rf fora da allowlist");
  });

  test("VALIDATE traz cada portão; CORRECT o laço; a volta ao VALIDATE é ↻", () => {
    expect(s[1]?.gates).toEqual([
      { name: "tipos", status: "ok" },
      { name: "testes", status: "failed" },
      { name: "wiki", status: "skip" },
    ]);
    expect(s[1]?.validationPassed).toBe(false);
    expect(s[2]?.correction).toBe(1);
    expect(s[2]?.next).toBe("VALIDATE");
    expect(s[2]?.loopBack).toBe(true);
    expect(s[0]?.loopBack).toBe(false);
  });

  test("REVIEW traz o veredito, os juízes do painel e os critérios", () => {
    expect(s[4]?.review).toEqual({
      approved: true,
      judges: [
        { name: "gpt-5.5", ok: true },
        { name: "gemini-3-pro", ok: false },
      ],
      criteria: { total: 7, failing: 0 },
    });
  });

  test("run em andamento: a fase seguinte aparece como running", () => {
    const vivo = steps(CORRECAO.slice(0, 7), { running: true });
    expect(vivo.map((x) => `${x.name}:${x.status}`)).toEqual(["IMPLEMENT:ok", "VALIDATE:running"]);
    expect(vivo[1]?.gates.map((g) => g.status)).toEqual(["ok", "failed", "skip"]);
    expect(vivo[1]?.end).toBeNull();
  });

  test("antes do primeiro phase_done, a fase do state.json", () => {
    const vivo = steps(CORRECAO.slice(0, 3), { running: true, currentPhase: "IMPLEMENT" });
    expect(vivo.map((x) => `${x.name}:${x.status}:${x.llmCalls}`)).toEqual(["IMPLEMENT:running:1"]);
  });

  test("delegações dentro de uma fase não viram cards soltos", () => {
    const comTime = [
      ev(0, "run_start"),
      ev(1, "delegate", { agent: "researcher" }),
      ev(2, "llm_call", { agent: "researcher", usd: 0.2 }),
      ev(3, "delegate_done", { agent: "researcher", ok: true }),
      ev(4, "phase_done", { phase: "IMPLEMENT", next: "DONE", ok: true }),
    ];
    const r = steps(comTime);
    expect(r.map((x) => x.name)).toEqual(["IMPLEMENT"]);
    expect(r[0]?.usd).toBe(0.2);
  });
});

describe("etapas de run agêntico", () => {
  const AGENTICO = [
    ev(0, "agentic_run_start"),
    ev(1, "agent_start", { agent: "manager", depth: 0 }),
    ev(2, "delegate", { agent: "implementer" }),
    ev(3, "agent_start", { agent: "implementer", depth: 1 }),
    ev(9, "llm_call", { agent: "implementer", model: "claude-sonnet-5-5", usd: 0.3 }),
    ev(10, "delegate_done", { agent: "implementer", ok: true }),
    ev(11, "agent_start", { agent: "reviewer", depth: 1 }),
    ev(12, "llm_call", { agent: "reviewer", model: "gpt-5.5", usd: 0.1 }),
  ];

  test("uma por delegação; a aberta aparece como running", () => {
    const r = steps(AGENTICO, { running: true });
    expect(r.map((x) => `${x.index}:${x.name}:${x.kind}:${x.status}`)).toEqual([
      "1:implementer:delegate:ok",
      "2:reviewer:delegate:running",
    ]);
    expect(r[0]?.durationMs).toBe(8_000);
    expect(r[0]?.models).toEqual(["claude-sonnet-5-5"]);
  });

  test("terminado, só as delegações concluídas", () => {
    expect(steps(AGENTICO).map((x) => x.name)).toEqual(["implementer"]);
  });
});

describe("árvore de delegações", () => {
  const tree = (r: ReturnType<typeof steps>) => r.map((x) => `${x.index}:${x.name}:d${x.depth}:p${x.parent}:∥${x.parallel}`);

  test("delegação aninhada (depth 2) aponta para a mãe; saem em pré-ordem", () => {
    const r = steps([
      ev(0, "agentic_run_start"),
      ev(1, "agent_start", { agent: "manager", depth: 0 }),
      ev(2, "delegate", { parentDepth: 0, agent: "implementer" }),
      ev(3, "agent_start", { agent: "implementer", depth: 1 }),
      ev(4, "delegate", { parentDepth: 1, agent: "researcher" }),
      ev(5, "agent_start", { agent: "researcher", depth: 2 }),
      ev(6, "llm_call", { agent: "researcher", usd: 0.1 }),
      ev(7, "delegate_done", { parentDepth: 1, agent: "researcher", ok: true }),
      ev(8, "llm_call", { agent: "implementer", usd: 0.2 }),
      ev(9, "delegate_done", { parentDepth: 0, agent: "implementer", ok: true }),
      ev(10, "delegate", { parentDepth: 0, agent: "reviewer" }),
      ev(11, "delegate_done", { parentDepth: 0, agent: "reviewer", ok: false }),
    ]);
    // O researcher termina antes do implementer, mas vem logo abaixo dele.
    expect(tree(r)).toEqual(["1:implementer:d1:pnull:∥null", "2:researcher:d2:p1:∥null", "3:reviewer:d1:pnull:∥null"]);
    expect(r[1]?.usd).toBe(0.1);
    expect(r[0]?.usd).toBe(0.2);
    expect(r[2]?.status).toBe("failed");
  });

  test("delegate sem parentDepth (hx antigo): a profundidade vem do agent_start", () => {
    const r = steps([
      ev(1, "delegate", { agent: "implementer" }),
      ev(2, "agent_start", { agent: "implementer", depth: 1 }),
      ev(3, "delegate", { agent: "researcher" }),
      ev(4, "agent_start", { agent: "researcher", depth: 2 }),
      ev(5, "delegate_done", { agent: "researcher", ok: true }),
      ev(6, "delegate_done", { agent: "implementer", ok: true }),
    ]);
    expect(tree(r)).toEqual(["1:implementer:d1:pnull:∥null", "2:researcher:d2:p1:∥null"]);
  });

  const TIME = [
    ev(0, "agentic_run_start"),
    ev(1, "agent_start", { agent: "manager", depth: 0 }),
    ev(2, "spawn_team", { n: 2, agents: ["implementer", "tester"] }),
    ev(2, "child_start", { parentSpanId: "m", spanId: "a", agentPath: "m/implementer#0", agent: "implementer" }),
    ev(2, "child_start", { parentSpanId: "m", spanId: "b", agentPath: "m/tester#1", agent: "tester" }),
    ev(3, "agent_start", { agent: "implementer", depth: 1 }),
    ev(3, "agent_start", { agent: "tester", depth: 1 }),
    ev(5, "llm_call", { agent: "tester", usd: 0.05 }),
    ev(8, "llm_call", { agent: "implementer", usd: 0.3 }),
  ];
  const FIM_DO_TIME = [
    ev(9, "child_done", { parentSpanId: "m", spanId: "a", agent: "implementer", ok: true }),
    ev(9, "child_done", { parentSpanId: "m", spanId: "b", agent: "tester", ok: false }),
    ev(10, "delegate", { parentDepth: 0, agent: "reviewer" }),
    ev(12, "delegate_done", { parentDepth: 0, agent: "reviewer", ok: true }),
  ];

  test("filhos de spawn_team com janelas sobrepostas são paralelos; o seguinte, não", () => {
    const r = steps([...TIME, ...FIM_DO_TIME]);
    expect(tree(r)).toEqual(["1:implementer:d1:pnull:∥1", "2:tester:d1:pnull:∥1", "3:reviewer:d1:pnull:∥null"]);
    expect(r.map((x) => x.status)).toEqual(["ok", "failed", "ok"]);
    expect(r[1]?.usd).toBe(0.05);
  });

  test("time em andamento: os filhos abertos já aparecem paralelos", () => {
    const r = steps(TIME, { running: true });
    expect(tree(r)).toEqual(["1:implementer:d1:pnull:∥1", "2:tester:d1:pnull:∥1"]);
    expect(r.every((x) => x.status === "running")).toBe(true);
  });

  test("delegações em sequência (fixture real) não são paralelas; fases ficam fora da árvore", () => {
    const ag = readSteps(join(import.meta.dir, "fixtures/runs-reais/agentico"));
    expect(ag.every((x) => x.depth === 1 && x.parent === null && x.parallel === null)).toBe(true);
    expect(ag.map((x) => x.index)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(steps(CORRECAO).every((x) => x.depth === 0 && x.parent === null && x.parallel === null)).toBe(true);
  });
});

test("portões: ok, FALHOU, skip; o resto é ignorado", () => {
  expect(parseGates("a=ok | b=FALHOU | c=skip | lixo")).toEqual([
    { name: "a", status: "ok" },
    { name: "b", status: "failed" },
    { name: "c", status: "skip" },
  ]);
  expect(parseGates(undefined)).toEqual([]);
});

test("fixtures reais: workflow IMPLEMENT → VALIDATE → REVIEW e agêntico por delegação", () => {
  const wf = readSteps(join(import.meta.dir, "fixtures/runs-reais/.ai/runs/20261004T230900-ad4f55"));
  expect(wf.map((x) => x.name)).toEqual(["IMPLEMENT", "VALIDATE", "REVIEW"]);
  expect(wf[1]?.gates.map((g) => g.name)).toEqual(["testes", "tipos"]);
  expect(wf[2]?.review?.approved).toBe(true);
  const ag = readSteps(join(import.meta.dir, "fixtures/runs-reais/agentico"));
  expect(ag.length).toBe(8);
  expect(ag.every((x) => x.kind === "delegate")).toBe(true);
});

test("cache incremental: as mesmas etapas que a leitura inteira, enquanto o run cresce", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "obs-steps-")), "run");
  mkdirSync(dir);
  const path = join(dir, "events.jsonl");
  writeFileSync(path, `${CORRECAO.slice(0, 7).join("\n")}\n`);
  const cache = createRunCache();
  expect(cache.steps(dir, { running: true })).toEqual(readSteps(dir, { running: true }));
  appendFileSync(path, `${CORRECAO.slice(7).join("\n")}\n`);
  const depois = cache.steps(dir, { running: false });
  expect(depois).toEqual(readSteps(dir));
  expect(depois.length).toBe(5);
});

test("VALIDATE leva o trecho da falha; a validação seguinte diz o que o laço consertou", () => {
  const s = steps(CORRECAO);
  expect(s[1]?.failure).toEqual({ gate: "testes", excerpt: "(fail) setup > menu\nExpected: 3\nReceived: 2" });
  expect(s[1]?.fixedGates).toEqual([]);
  expect(s[3]?.failure).toBeNull();
  expect(s[3]?.fixedGates).toEqual(["testes"]);
});

test("resumo do run: phaseOk acompanha phases (mini-trilho da lista)", async () => {
  const { readRun } = await import("../src/sources/runs.ts");
  const dir = join(mkdtempSync(join(tmpdir(), "obs-trail-")), "run");
  mkdirSync(dir);
  writeFileSync(join(dir, "events.jsonl"), `${CORRECAO.join("\n")}\n`);
  const r = readRun(dir);
  expect(r.phases).toEqual(["IMPLEMENT", "VALIDATE", "CORRECT", "VALIDATE", "REVIEW"]);
  expect(r.phaseOk).toEqual([true, false, true, true, true]);
});
