// ADR-0043: ledger por critério — leitura do bloco `criteria`, evidência, painel e a regra de
// progresso do CORRECT_CHECK.
import { expect, test } from "bun:test";
import {
  hasEvidence,
  ledgerRepairRequest,
  mergeLedgers,
  parseLedger,
  reReviewBlock,
  reviewRequest,
  unevidenced,
} from "../../src/prompts/review.ts";
import {
  failingSection,
  lastLedgerLines,
  ledgerSummary,
  progressDecision,
  recordReview,
} from "../../src/workflows/ledger.ts";
import { createRunState } from "../../src/workflows/runner.ts";

const block = (lines: string[]) => `REJECTED\nnotas\n\`\`\`criteria\n${lines.join("\n")}\n\`\`\`\n`;

test("parseLedger: uma linha JSON por critério, último bloco, linha ilegível ignorada", () => {
  const out = block([
    '{"id": "C1", "verdict": "unmet", "evidence": "src/a.ts:12 sem validação"}',
    '{"id": "C2", "verdict": "MET", "evidence": "test/a.test.ts:3"}',
    "isto não é json",
    '{"id": "C3", "verdict": "talvez", "evidence": "x"}',
    '{"id": 4, "verdict": "partial", "evidence": "src/b.ts:9"},',
  ]);
  expect(parseLedger(out)).toEqual([
    { id: "C1", verdict: "unmet", evidence: "src/a.ts:12 sem validação" },
    { id: "C2", verdict: "met", evidence: "test/a.test.ts:3" },
    { id: "4", verdict: "partial", evidence: "src/b.ts:9" },
  ]);
  expect(parseLedger("REJECTED\nsó notas")).toBeNull();
  // array JSON também vale
  expect(
    parseLedger('APPROVED\n```criteria\n[{"id":"R1","verdict":"met","evidence":"a.ts:1"}]\n```'),
  ).toEqual([{ id: "R1", verdict: "met", evidence: "a.ts:1" }]);
});

test("evidência exige arquivo:linha; reprovação sem ela é inválida", () => {
  expect(hasEvidence("src/a.ts:12")).toBe(true);
  expect(hasEvidence("Makefile:3 alvo ausente")).toBe(true);
  expect(hasEvidence("falta o teste")).toBe(false);
  expect(hasEvidence("")).toBe(false);
  const ids = unevidenced([
    { id: "C1", verdict: "unmet", evidence: "falta" },
    { id: "C2", verdict: "partial", evidence: "src/x.ts:4" },
    { id: "C3", verdict: "met", evidence: "" },
  ]).map((c) => c.id);
  expect(ids).toEqual(["C1"]);
  expect(ledgerRepairRequest("REJECTED\nx", ["C1"])).toContain("without a file:line");
});

test("painel: critério falha se qualquer juiz o reprova com evidência; evidências juntas", () => {
  const merged = mergeLedgers([
    {
      judge: "claude-opus-5-5",
      criteria: [
        { id: "C1", verdict: "met", evidence: "a.ts:1" },
        { id: "C2", verdict: "partial", evidence: "b.ts:2" },
      ],
    },
    {
      judge: "gemini-3-flash",
      criteria: [
        { id: "C1", verdict: "unmet", evidence: "a.ts:9" },
        { id: "C2", verdict: "unmet", evidence: "b.ts:3" },
      ],
    },
  ]);
  expect(merged).toEqual([
    { id: "C1", verdict: "unmet", evidence: "[gemini-3-flash] a.ts:9" },
    {
      id: "C2",
      verdict: "unmet",
      evidence: "[claude-opus-5-5] b.ts:2; [gemini-3-flash] b.ts:3",
    },
  ]);
});

test("pedido ao revisor pede o ledger com os três vereditos", () => {
  const text = reviewRequest("x", []);
  expect(text).toContain("```criteria");
  expect(text).toContain('"verdict": "met" | "unmet" | "partial"');
});

function rejected(state: ReturnType<typeof createRunState>, round: number, failing: string[]) {
  const ids = ["C1", "C2", "C3", "C4"];
  recordReview(state, {
    round,
    approved: failing.length === 0,
    ref: null,
    criteria: ids.map((id) =>
      failing.includes(id)
        ? { id, verdict: "unmet" as const, evidence: `src/${id}.ts:${round}` }
        : { id, verdict: "met" as const, evidence: "ok.ts:1" },
    ),
  });
}

test("progresso: segue enquanto o conjunto encolhe; parado nomeia critério e rodada", () => {
  const st = createRunState("r", "REVIEW");
  rejected(st, 1, ["C1", "C2", "C3"]);
  expect(progressDecision(st).kind).toBe("progress");
  rejected(st, 2, ["C1", "C2"]);
  expect(progressDecision(st).kind).toBe("progress");
  rejected(st, 3, ["C1", "C2"]);
  const d = progressDecision(st);
  expect(d.kind).toBe("stall");
  if (d.kind === "stall") {
    expect(d.failing).toEqual(["C1", "C2"]);
    expect(d.reason).toContain("C1 (desde a revisão 1)");
  }
  // conjunto diferente do mesmo tamanho também é parada
  rejected(st, 4, ["C3", "C4"]);
  expect(progressDecision(st).kind).toBe("stall");
});

test("ledger: histórico por critério, rodadas que falha, seção do handoff e JSON do state.json", () => {
  const st = createRunState("r", "REVIEW");
  rejected(st, 1, ["C1", "C2"]);
  rejected(st, 2, ["C1"]);
  const copy = createRunState("r", "REVIEW");
  copy.data = JSON.parse(JSON.stringify(st.data));
  const lines = lastLedgerLines(copy);
  expect(lines.find((l) => l.id === "C1")).toMatchObject({ failingRounds: 2, since: 1 });
  expect(lines.find((l) => l.id === "C2")).toMatchObject({ verdict: "met", failingRounds: 0 });
  const section = failingSection(copy);
  expect(section).toContain("## Failing criteria");
  expect(section).toContain("- C1 (unmet, failing for 2 reviews): src/C1.ts:2");
  expect(section).not.toContain("C2 (");
  expect(ledgerSummary(copy)).toMatchObject({
    round: 2,
    total: 4,
    failing: ["C1"],
    oldest: { id: "C1", rounds: 2, since: 1 },
  });
  const re = reReviewBlock(3, lines, "## Current repository diff\nx");
  expect(re.indexOf("- C1: unmet (failing since review 1)")).toBeLessThan(re.indexOf("- C2: met"));
  expect(re).toContain("Confirm each previously unmet or partial line first");
});
