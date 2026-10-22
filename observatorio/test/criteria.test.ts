// Critérios da revisão (aba "critérios" da TUI, hx ADR-0043): status por rodada, rodada em que
// passou, rodadas falhando e onde os juízes do painel discordaram.
import { expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyCriteriaLine,
  finishCriteria,
  freshCriteriaState,
  readCriteria,
  verdictOf,
} from "../src/sources/criteria.ts";
import { createRunCache } from "../src/sources/run-cache.ts";

const T0 = 1_791_000_000;
let seq = 0;
const ev = (kind: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ ts: T0 + ++seq, runId: "r", seq, kind, ...extra });

function criteria(lines: string[]) {
  const st = freshCriteriaState();
  for (const l of lines) applyCriteriaLine(st, l);
  return finishCriteria(st);
}

const table = (rows: [string, string, string][]) =>
  ["| # | Critério | Veredito | Evidência |", "|---|---|---|---|", ...rows.map(([i, t, v]) => `| ${i} | ${t} | ${v} | \`a.ts:1\` |`)].join(
    "\n",
  );

const ledger = (round: number, total: number, failing: string[]) =>
  ev("review_ledger", { round, approved: failing.length === 0, total, failing });

/** Revisor único, três rodadas: C2 falha duas vezes e passa na 3ª; C3 passa e volta a falhar. */
const TRES_RODADAS = [
  ev("run_start", { task: "x" }),
  ev("review", { approved: false, notes: `REJECTED\n\n${table([["C1", "Primeiro", "atendido"], ["C2", "Segundo", "não atendido"], ["C3", "Terceiro", "atendido"]])}` }),
  ledger(1, 3, ["C2"]),
  ev("review", { approved: false, notes: `REJECTED\n\n${table([["C1", "Primeiro", "atendido"], ["C2", "Segundo", "atendido em parte"], ["C3", "Terceiro", "atendido"]])}` }),
  ledger(2, 3, ["C2"]),
  ev("review", { approved: false, notes: "REJECTED" }),
  ledger(3, 3, ["C3"]),
];

test("sem review_ledger (ou só `{ round }`, revisão sem ledger) não há critérios", () => {
  expect(criteria([ev("run_start"), ev("review", { approved: true, notes: table([["C1", "x", "atendido"]]) })])).toBeNull();
  expect(criteria([ev("review", { approved: true, notes: "APPROVED" }), ev("review_ledger", { round: 1 })])).toBeNull();
});

test("por critério: status final, rodada em que passou e rodadas falhando", () => {
  const c = criteria(TRES_RODADAS);
  expect(c?.rounds.map((r) => [r.round, r.failing, r.total])).toEqual([
    [1, 1, 3],
    [2, 1, 3],
    [3, 1, 3],
  ]);
  const by = new Map(c?.items.map((i) => [i.id, i]));
  expect([...by.keys()]).toEqual(["C1", "C2", "C3"]);
  expect(by.get("C1")).toMatchObject({ title: "Primeiro", finalStatus: "met", passedRound: 1, failingRounds: 0 });
  expect(by.get("C2")?.rounds.map((r) => r.status)).toEqual(["unmet", "partial", "met"]);
  expect(by.get("C2")).toMatchObject({ finalStatus: "met", passedRound: 3, failingRounds: 2, judgesDisagreed: false });
  // Passou nas duas primeiras e voltou a falhar: termina falhando, sem rodada de aprovação.
  expect(by.get("C3")).toMatchObject({ finalStatus: "unmet", passedRound: null, failingRounds: 1 });
  // Sem painel, nenhum voto por juiz.
  expect(by.get("C2")?.rounds[0]?.judges).toEqual([]);
});

test("painel com um juiz reprovando: o failing é dele, o outro passa tudo — discordância", () => {
  const c = criteria([
    ev("review_panel", { judges: ["gpt-5.5", "gemini-3-flash"], verdicts: ["approved", "rejected"], approved: false }),
    ev("review", { approved: false, notes: "### Juiz gemini-3-flash\nREJECTED\n" }),
    ledger(1, 2, ["B1"]),
    ev("review_panel", { judges: ["gpt-5.5", "gemini-3-flash"], verdicts: ["approved", "approved"], approved: true }),
    ev("review", { approved: true, notes: "### Juiz gpt-5.5\nAPPROVED\n" }),
    ledger(2, 2, []),
  ]);
  const b1 = c?.items.find((i) => i.id === "B1");
  expect(b1?.rounds[0]?.judges).toEqual([
    { judge: "gpt-5.5", status: "met" },
    { judge: "gemini-3-flash", status: "unmet" },
  ]);
  expect(b1).toMatchObject({ judgesDisagreed: true, passedRound: 2, failingRounds: 1 });
  expect(c?.rounds[0]?.judges).toEqual([
    { name: "gpt-5.5", ok: true },
    { name: "gemini-3-flash", ok: false },
  ]);
});

test("painel com os dois reprovando: voto por juiz das tabelas; sem tabela, voto desconhecido", () => {
  const notes = [
    "### Juiz claude-opus-5",
    "REJECTED",
    table([["A1", "Um", "não atendido"], ["A2", "Dois", "atendido"]]),
    "",
    "### Juiz gpt-5.5",
    "REJECTED",
    table([["A1", "Um", "não atendido"], ["A2", "Dois", "parcial"]]),
  ].join("\n");
  const c = criteria([
    ev("review_panel", { judges: ["claude-opus-5", "gpt-5.5", "gemini-3-flash"], verdicts: ["rejected", "rejected", "rejected"], approved: false }),
    ev("review", { approved: false, notes }),
    ledger(1, 3, ["A1", "A2", "A3"]),
  ]);
  const by = new Map(c?.items.map((i) => [i.id, i]));
  expect(by.get("A1")?.rounds[0]?.judges.map((j) => j.status)).toEqual(["unmet", "unmet", null]);
  expect(by.get("A1")?.judgesDisagreed).toBe(false);
  expect(by.get("A2")?.rounds[0]?.status).toBe("partial");
  expect(by.get("A2")?.rounds[0]?.judges.map((j) => j.status)).toEqual(["met", "partial", null]);
  expect(by.get("A2")?.judgesDisagreed).toBe(true);
  // Só no failing (cortado das notas): sem título, falha por padrão como unmet.
  expect(by.get("A3")).toMatchObject({ title: null, finalStatus: "unmet" });
});

test("critério que entra só numa rodada posterior fica ausente nas anteriores quando a tabela cobre o total", () => {
  const c = criteria([
    ev("review", { approved: true, notes: table([["X1", "a", "atendido"]]) }),
    ledger(1, 1, []),
    ev("review", { approved: false, notes: table([["X1", "a", "atendido"], ["X2", "b", "não atendido"]]) }),
    ledger(2, 2, ["X2"]),
  ]);
  const x2 = c?.items.find((i) => i.id === "X2");
  expect(x2?.rounds.map((r) => r.status)).toEqual(["absent", "unmet"]);
  expect(x2?.failingRounds).toBe(1);
});

test("o bloco ```criteria vale sobre a tabela e linha cortada pelo teto fica fora", () => {
  const notes = `${table([["F1", "Um", "atendido"]])}\n\n\`\`\`criteria\n{"id":"F1","verdict":"partial","evidence":"a.ts:1"}\n{"id":"F2","verd`;
  const c = criteria([ev("review", { approved: false, notes }), ledger(1, 2, ["F1", "F2"])]);
  expect(c?.items.map((i) => [i.id, i.finalStatus])).toEqual([
    ["F1", "partial"],
    ["F2", "unmet"],
  ]);
});

test("verdictOf entende o vocabulário dos revisores", () => {
  expect(verdictOf("atendido")).toBe("met");
  expect(verdictOf("atendido (pelos gates)")).toBe("met");
  expect(verdictOf("corrigido")).toBe("met");
  expect(verdictOf("**não atendido**")).toBe("unmet");
  expect(verdictOf("não atendido (parcial)")).toBe("partial");
  expect(verdictOf("atendido em parte")).toBe("partial");
  expect(verdictOf("unmet")).toBe("unmet");
  expect(verdictOf("met")).toBe("met");
  expect(verdictOf("?")).toBeNull();
});

test("forma real (finance-plan, painel opus ✗ · gemini ✓, notas cortadas): 5 falham na 1ª e passam na 2ª", () => {
  const c = readCriteria(join(import.meta.dir, "fixtures", "runs-reais", "revisao-painel"));
  expect(c?.rounds.map((r) => [r.round, r.approved, r.failing, r.total])).toEqual([
    [1, false, 5, 10],
    [2, true, 0, 10],
  ]);
  expect(c?.items.map((i) => i.id)).toEqual(["H1", "H2", "H3", "A2.1", "A2.2", "A2.3", "A2.4", "C1", "S1", "S2"]);
  const by = new Map(c?.items.map((i) => [i.id, i]));
  expect(by.get("H1")).toMatchObject({ passedRound: 1, failingRounds: 0, judgesDisagreed: false });
  expect(by.get("C1")?.rounds[0]?.status).toBe("partial");
  expect(by.get("S2")).toMatchObject({ title: null, passedRound: 2, failingRounds: 1, judgesDisagreed: true });
  expect(by.get("A2.3")?.rounds[0]?.judges).toEqual([
    { judge: "claude-opus-5", status: "unmet" },
    { judge: "gemini-3-flash", status: "met" },
  ]);
});

test("o cache dá o mesmo resultado que readCriteria, também com o arquivo crescendo", () => {
  const dir = mkdtempSync(join(tmpdir(), "obs-criterios-"));
  const path = join(dir, "events.jsonl");
  writeFileSync(path, `${TRES_RODADAS.slice(0, 3).join("\n")}\n`);
  const cache = createRunCache();
  expect(cache.criteria(dir)).toEqual(readCriteria(dir));
  expect(cache.criteria(dir)?.rounds.length).toBe(1);
  appendFileSync(path, `${TRES_RODADAS.slice(3).join("\n")}\n`);
  const depois = cache.criteria(dir);
  expect(depois).toEqual(readCriteria(dir));
  expect(depois?.rounds.length).toBe(3);
  expect(createRunCache().criteria(join(dir, "nao-existe"))).toBeNull();
});
