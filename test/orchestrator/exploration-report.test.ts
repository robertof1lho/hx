import { expect, test } from "bun:test";
// Emenda ADR-0007: o report.json de cada run guarda os avisos de exploração (modo, quantos,
// se o limite cortou, leituras entre o primeiro aviso e a escrita) para comparar os modos.
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Spend } from "../../src/kernel/budget.ts";
import { EventLog } from "../../src/kernel/events.ts";
import { ExplorationTally } from "../../src/orchestrator/exploration-report.ts";
import { RunRecords } from "../../src/orchestrator/run-records.ts";
import type { RunSummary } from "../../src/orchestrator/types.ts";
import { WebAccessLedger } from "../../src/tools/web.ts";

const nudge = (agent: string) => ({ kind: "exploration_nudge", agent, reads: 8, threshold: 8 });
const resolved = (agent: string, readsAfterNudge: number) => ({
  kind: "exploration_nudge_resolved",
  agent,
  readsAfterNudge,
});

test("sem aviso: zero, sem limite, readsAfterFirstNudge null", () => {
  expect(new ExplorationTally().report("tool_result")).toEqual({
    mode: "tool_result",
    nudges: 0,
    limitReached: false,
    readsAfterFirstNudge: null,
  });
});

test("primeiro aviso resolvido por escrita do mesmo agente: as leituras depois dele", () => {
  const t = new ExplorationTally();
  for (const rec of [nudge("implementer"), resolved("reader", 9), resolved("implementer", 3)]) {
    t.observe(rec);
  }
  t.observe(nudge("implementer"));
  t.observe(resolved("implementer", 7)); // segundo aviso: não muda a medida do primeiro
  expect(t.report("user_message")).toMatchObject({ nudges: 2, readsAfterFirstNudge: 3 });
});

test("primeiro aviso que termina no limite: limitReached e readsAfterFirstNudge null", () => {
  const t = new ExplorationTally();
  t.observe(nudge("implementer"));
  t.observe({ kind: "exploration_limit", agent: "implementer", reads: 20 });
  expect(t.report("tool_result")).toMatchObject({
    nudges: 1,
    limitReached: true,
    readsAfterFirstNudge: null,
  });
});

test("novo aviso do mesmo agente antes de escrita: a primeira sequência fica null", () => {
  const t = new ExplorationTally();
  t.observe(nudge("implementer")); // agente que terminou sem escrever
  t.observe(nudge("implementer")); // outro loop do mesmo perfil
  t.observe(resolved("implementer", 1));
  expect(t.report("tool_result").readsAfterFirstNudge).toBeNull();
});

function records() {
  const dir = mkdtempSync(join(tmpdir(), "hx-records-exploration-"));
  const log = new EventLog(dir, { echo: false });
  const r = new RunRecords("run", dir, log, new Spend(), [], new WebAccessLedger());
  return { dir, log, r };
}

test("report do --agentic leva exploration a partir dos eventos do run", () => {
  const { dir, log, r } = records();
  r.explorationMode = "tool_result";
  log.emit("exploration_nudge", { agent: "manager", mode: "tool_result", reads: 8, threshold: 8 });
  log.emit("exploration_nudge_resolved", {
    agent: "manager",
    mode: "tool_result",
    readsAfterNudge: 2,
  });
  r.finishAgentic("completed", 3);
  const report = JSON.parse(readFileSync(join(dir, "report.json"), "utf8"));
  expect(report.exploration).toEqual({
    mode: "tool_result",
    nudges: 1,
    limitReached: false,
    readsAfterFirstNudge: 2,
  });
});

test("report de workflow (decorate) e o legado sem modo definido", () => {
  const { log, r } = records();
  const summary = { runId: "run", outcome: "halted_no_progress" } as RunSummary;
  r.decorate(summary);
  expect(summary.exploration).toBeUndefined();
  r.explorationMode = "user_message";
  log.emit("exploration_nudge", { agent: "implementer", mode: "user_message", reads: 8 });
  log.emit("exploration_limit", { agent: "implementer", reads: 20 });
  r.decorate(summary);
  expect(summary.exploration).toEqual({
    mode: "user_message",
    nudges: 1,
    limitReached: true,
    readsAfterFirstNudge: null,
  });
});
