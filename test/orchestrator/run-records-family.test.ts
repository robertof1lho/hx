import { expect, test } from "bun:test";
// ADR-0030 (emenda 2026-10-09): juiz servido pela família do implementador (`family_guard =
// "prefer"`) deixa uma linha clara nos avisos e um campo no report.json, para os evals excluírem
// ou marcarem esses runs.
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Spend } from "../../src/kernel/budget.ts";
import { EventLog } from "../../src/kernel/events.ts";
import { RunRecords } from "../../src/orchestrator/run-records.ts";
import type { RunSummary } from "../../src/orchestrator/types.ts";
import { WebAccessLedger } from "../../src/tools/web.ts";

function records() {
  const dir = mkdtempSync(join(tmpdir(), "hx-records-family-"));
  const log = new EventLog(dir, { echo: false });
  const warnings: string[] = [];
  const r = new RunRecords("run", dir, log, new Spend(), warnings, new WebAccessLedger());
  return { dir, log, warnings, r };
}

const degraded = {
  agent: "completion-judge",
  requested: "gpt-5.6-terra",
  model: "claude-opus-5-5",
  family: "anthropic",
  reason: "no_other_family_available",
};

test("C3: model_family_degraded vira aviso legível e familyDegraded no report do --agentic", () => {
  const { dir, r } = records();
  r.noteFamilyDegraded(degraded);
  r.noteFamilyDegraded(degraded); // várias chamadas, uma entrada
  const summary = r.finishAgentic("completed", 3);
  expect(summary.familyDegraded).toEqual([
    {
      agent: "completion-judge",
      requested: "gpt-5.6-terra",
      model: "claude-opus-5-5",
      reason: "no_other_family_available",
    },
  ]);
  expect(summary.warnings).toEqual([
    "julgamento sem independência de família: completion-judge julgou com claude-opus-5-5 (gpt-5.6-terra e a outra família sem modelo utilizável)",
  ]);
  const report = JSON.parse(readFileSync(join(dir, "report.json"), "utf8"));
  expect(report.familyDegraded).toHaveLength(1);
});

test("F1: family_guard = model — o aviso diz o modo, não a outra família esgotada", () => {
  const { r, warnings } = records();
  r.noteFamilyDegraded({
    agent: "reviewer",
    requested: "claude-opus-5-5",
    model: "claude-opus-5-5",
    family: "anthropic",
    reason: "family_guard_model",
  });
  expect(warnings).toEqual([
    'julgamento sem independência de família: reviewer julgou com claude-opus-5-5 (family_guard = "model")',
  ]);
  expect(r.familyDegraded[0]?.reason).toBe("family_guard_model");
});

test("C3: sem degradação, o report não ganha o campo", () => {
  const { r } = records();
  const summary = r.finishAgentic("completed", 1);
  expect(summary.familyDegraded).toBeUndefined();
  expect(summary.warnings).toBeUndefined();
});

test("C3: o report do run de workflow também leva familyDegraded", () => {
  const { r } = records();
  r.noteFamilyDegraded(degraded);
  const summary = { runId: "run", outcome: "completed" } as RunSummary;
  r.decorate(summary);
  expect(summary.familyDegraded).toHaveLength(1);
  expect(summary.warnings?.[0]).toContain("julgamento sem independência de família");
});
