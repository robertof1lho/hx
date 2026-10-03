import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectStats, formatStats } from "../../src/cli-commands/stats.ts";

const CLI = join(import.meta.dir, "..", "..", "src", "cli.ts");
const BUN = process.execPath;

const jsonl = (rows: object[]) => `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`;

// Fixture: r1 completo, r2 só report, r3 só events, r4 e r5 vazios (sem artefatos).
function runsFixture(): string {
  const root = mkdtempSync(join(tmpdir(), "hx-stats-"));
  const runs = join(root, ".ai", "runs");
  const mk = (id: string) => {
    mkdirSync(join(runs, id), { recursive: true });
    return join(runs, id);
  };
  const r1 = mk("r1");
  writeFileSync(
    join(r1, "report.json"),
    JSON.stringify({
      outcome: "completed",
      spend: {
        usdEquivalent: 0.5,
        inputTokens: 1000,
        tokensCached: 400,
        outputTokens: 100,
        tokens: 1100,
      },
    }),
  );
  writeFileSync(
    join(r1, "events.jsonl"),
    jsonl([
      { kind: "run_start" },
      { kind: "eager_skill_missing", missing: [] },
      { kind: "llm_call", agent: "main", model: "m1", inTokens: 600, outTokens: 60, usd: 0.3 },
      { kind: "phase_done", phase: "IMPLEMENT" },
      { kind: "llm_call", agent: "reviewer", model: "m2", inTokens: 400, outTokens: 40, usd: 0.2 },
      { kind: "phase_done", phase: "REVIEW" },
    ]),
  );
  const r2 = mk("r2");
  writeFileSync(
    join(r2, "report.json"),
    JSON.stringify({
      outcome: "halted_llm_error",
      failureClass: "provider",
      spend: {
        usdEquivalent: 0.25,
        inputTokens: 500,
        tokensCached: 100,
        outputTokens: 50,
        tokens: 550,
      },
    }),
  );
  const r3 = mk("r3");
  writeFileSync(
    join(r3, "events.jsonl"),
    jsonl([
      { kind: "eager_skill_missing", missing: [] },
      { kind: "eager_skill_missing", missing: [] },
      { kind: "review_inconclusive" },
      { kind: "llm_call", agent: "main", model: "m1", inTokens: 10, outTokens: 1, usd: 0.01 },
    ]),
  );
  mk("r4");
  mk("r5");
  return root;
}

test("Q14.1: totais batem com a soma (jq) dos report.json e llm_call", () => {
  const s = collectStats(join(runsFixture(), ".ai", "runs"));
  expect(s.dirs).toBe(5);
  expect(s.totals.runs).toBe(2);
  expect(s.totals.usdEquivalent).toBeCloseTo(0.75, 9);
  expect(s.totals.inputTokens).toBe(1500);
  expect(s.totals.tokensCached).toBe(500);
  expect(s.totals.outputTokens).toBe(150);
  expect(s.totals.tokens).toBe(1650);
  expect(s.totals.cacheHitRate).toBeCloseTo(500 / 1500, 9);
  expect(s.failureClass).toEqual({ provider: 1 });
  expect(s.byAgent.main).toEqual({ calls: 2, inTokens: 610, outTokens: 61, usd: 0.31 });
  expect(s.byModel.m2).toEqual({ calls: 1, inTokens: 400, outTokens: 40, usd: 0.2 });
  expect(s.byPhase.IMPLEMENT?.calls).toBe(1);
  expect(s.byPhase.REVIEW?.calls).toBe(1);
  expect(s.byPhase["(sem fase)"]?.calls).toBe(1);
});

test("Q14.2: lista avisos presentes em ≥ 2 runs", () => {
  const s = collectStats(join(runsFixture(), ".ai", "runs"));
  expect(s.recurringWarnings).toEqual([{ kind: "eager_skill_missing", runs: 2 }]);
  expect(formatStats(s)).toContain("eager_skill_missing (2 runs)");
});

test("Q14.3: mostra quantos diretórios não têm events.jsonl nem report.json", async () => {
  const root = runsFixture();
  const s = collectStats(join(root, ".ai", "runs"));
  expect(s.withoutArtifacts).toBe(2);
  expect(s.withEvents).toBe(2);
  expect(s.withReport).toBe(2);
  const proc = Bun.spawn([BUN, "run", CLI, "stats", "--root", root], { stdout: "pipe" });
  expect(await proc.exited).toBe(0);
  expect(await new Response(proc.stdout).text()).toContain("sem events nem report: 2");
  const pj = Bun.spawn([BUN, "run", CLI, "stats", "--json", "--root", root], { stdout: "pipe" });
  expect(await pj.exited).toBe(0);
  expect(JSON.parse(await new Response(pj.stdout).text()).withoutArtifacts).toBe(2);
}, 15_000);
