// Testes ocultos do caso 01 (F1b, o agente não os vê). Tirados de test/runs.test.ts do commit
// 27d7178 do observatório; só usam o contrato da tarefa (readRun, listRuns, a CLI) e as fixtures
// reais que já estão na árvore inicial. O check.sh os copia para hx-oracle/ na hora do veredito.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listRuns, readRun } from "../src/sources/runs.ts";

const REPO = join(import.meta.dir, "..");
const reaisRoot = join(REPO, "test", "fixtures", "runs-reais");
const reaisDir = join(reaisRoot, ".ai", "runs");
const runsDir = join(REPO, "test", "fixtures", "runs", ".ai", "runs");
const runReal = "20261004T230900-ad4f55";
const runVazio = "20260920T193145-87731a";

interface ReportReal {
  outcome: string;
  phases: string[];
  spend: { usdEquivalent: number; tokens: number; elapsedS: number };
}

describe("oráculo F1b: readRun com dados reais", () => {
  test("C1 ts numérico (segundos com fração) vira ISO 8601 em startedAt/endedAt", () => {
    const s = readRun(join(reaisDir, runReal));
    expect(s.startedAt).toBe("2026-10-04T23:09:00.960Z");
    expect(s.endedAt).toBe("2026-10-04T23:11:58.250Z");
  });

  test("C1 ts em texto ISO continua aceito e sai normalizado", () => {
    const s = readRun(join(runsDir, "run-completed"));
    expect(typeof s.startedAt).toBe("string");
    expect(s.startedAt).toBe(new Date(s.startedAt as string).toISOString());
  });

  test("C2 outcome, fases e gasto iguais aos do report.json real", () => {
    const report = JSON.parse(readFileSync(join(reaisDir, runReal, "report.json"), "utf8")) as ReportReal;
    const s = readRun(join(reaisDir, runReal));
    expect(s.outcome).toBe("completed");
    expect(s.phases).toEqual(["IMPLEMENT", "VALIDATE", "REVIEW"]);
    expect(s.usdEquivalent).toBe(report.spend.usdEquivalent);
    expect(s.tokens).toBe(report.spend.tokens);
    expect(s.elapsedS).toBe(report.spend.elapsedS);
  });

  test("C3 pasta vazia: outcome empty e um aviso, não running", () => {
    const s = readRun(join(reaisDir, runVazio));
    expect(s.outcome).toBe("empty");
    expect(s.warnings.length).toBeGreaterThanOrEqual(1);
    expect(s.startedAt).toBeNull();
    expect(s.usdEquivalent).toBe(0);
  });

  test("C4 report.json malformado: aviso e o resumo cai para os eventos", () => {
    const tmp = mkdtempSync(join(tmpdir(), "obs-oraculo-"));
    try {
      const dir = join(tmp, "run-report-quebrado");
      mkdirSync(dir);
      const start = JSON.stringify({ kind: "run_start", ts: 1791155340.96, task: "Tarefa X" });
      const end = JSON.stringify({
        kind: "run_end",
        ts: 1791155400,
        outcome: "failed",
        spend: { usdEquivalent: 0.25, tokens: 42, elapsedS: 59.04, cacheHitRate: 0.5 },
      });
      writeFileSync(join(dir, "events.jsonl"), `${start}\n${end}\n`);
      writeFileSync(join(dir, "report.json"), '{"outcome": "completed", "spend": {');
      const s = readRun(dir);
      expect(s.warnings.some((w) => w.includes("report.json"))).toBe(true);
      expect(s.outcome).toBe("failed");
      expect(s.usdEquivalent).toBe(0.25);
      expect(s.tokens).toBe(42);
      expect(s.elapsedS).toBe(59.04);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("oráculo F1b: listRuns e CLI com dados reais", () => {
  test("C5 ordena pelo início; sem run_start usa a data do runId", () => {
    expect(listRuns(reaisRoot).map((s) => s.runId)).toEqual([runReal, runVazio]);
  });

  test("C5 run sem run_start fica entre runs com run_start, pela data do runId", () => {
    const tmp = mkdtempSync(join(tmpdir(), "obs-oraculo-"));
    try {
      const runs = join(tmp, ".ai", "runs");
      mkdirSync(join(runs, "20261004T231000-aaaaaa"), { recursive: true });
      for (const [id, ts] of [
        ["20261004T230900-bbbbbb", 1791155340.96],
        ["20261004T231100-cccccc", 1791155460],
      ] as const) {
        mkdirSync(join(runs, id), { recursive: true });
        writeFileSync(join(runs, id, "events.jsonl"), `${JSON.stringify({ kind: "run_start", ts, task: "t" })}\n`);
      }
      expect(listRuns(tmp).map((s) => s.runId)).toEqual([
        "20261004T231100-cccccc",
        "20261004T231000-aaaaaa",
        "20261004T230900-bbbbbb",
      ]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("C6 bun src/cli.ts runs <raiz> com runs reais: sem erro, duas linhas", () => {
    const r = Bun.spawnSync(["bun", join(REPO, "src", "cli.ts"), "runs", reaisRoot]);
    expect(r.exitCode).toBe(0);
    const lines = r.stdout.toString().trim().split("\n").filter((l) => l.length > 0);
    expect(lines.length).toBe(2);
    expect(lines[0]).toContain(runReal);
    expect(lines[0]).toContain("completed");
    expect(lines[1]).toContain(runVazio);
    expect(lines[1]).toContain("empty");
  });
});
