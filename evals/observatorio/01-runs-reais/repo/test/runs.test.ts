import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { listRuns, readRun } from "../src/sources/runs.ts";

const fixturesRoot = join(import.meta.dir, "fixtures", "runs");
const runsDir = join(fixturesRoot, ".ai", "runs");

describe("readRun", () => {
  test("run concluído traz outcome, fases em ordem, usd, tokens, cacheHitRate e duração do report.json", () => {
    const summary = readRun(join(runsDir, "run-completed"));
    expect(summary.runId).toBe("run-completed");
    expect(summary.outcome).toBe("success");
    expect(summary.phases).toEqual(["plan", "implement"]);
    expect(summary.usdEquivalent).toBe(0.5123);
    expect(summary.tokens).toBe(1234);
    expect(summary.cacheHitRate).toBe(0.3);
    expect(summary.elapsedS).toBe(1200);
    expect(summary.task).toBe("Corrigir bug no parser");
    expect(summary.failureClass).toBeNull();
    expect(summary.warnings).toEqual([]);
  });

  test("run sem run_end e sem report.json sai com outcome running sem lançar erro", () => {
    const summary = readRun(join(runsDir, "run-running"));
    expect(summary.outcome).toBe("running");
    expect(summary.endedAt).toBeNull();
    expect(summary.phases).toEqual(["diagnostico"]);
    expect(summary.task).toBe("Investigar lentidão no servidor");
    expect(summary.warnings).toEqual([]);
  });

  test("linha JSON quebrada é ignorada e registrada em warnings; resto do run é lido", () => {
    const summary = readRun(join(runsDir, "run-broken-line"));
    expect(summary.warnings.length).toBe(1);
    expect(summary.warnings[0]).toContain("inválida");
    expect(summary.phases).toEqual(["atualizacao"]);
    expect(summary.outcome).toBe("failure");
    expect(summary.task).toBe("Atualizar dependências");
  });

  test("pasta sem report.json usa run_end.spend dos eventos", () => {
    const summary = readRun(join(runsDir, "run-broken-line"));
    expect(summary.usdEquivalent).toBe(0.12);
    expect(summary.tokens).toBe(500);
    expect(summary.cacheHitRate).toBe(0.1);
    expect(summary.elapsedS).toBe(600);
    expect(summary.failureClass).toBe("timeout");
  });
});

describe("listRuns", () => {
  test("ordena do mais recente para o mais antigo e ignora entradas que não são pastas", () => {
    const summaries = listRuns(fixturesRoot);
    expect(summaries.map((s) => s.runId)).toEqual(["run-broken-line", "run-running", "run-completed"]);
  });
});

describe("cli", () => {
  test("bun src/cli.ts runs <raiz> imprime uma linha por run", () => {
    const result = Bun.spawnSync(["bun", join(import.meta.dir, "..", "src", "cli.ts"), "runs", fixturesRoot]);
    const stdout = result.stdout.toString();
    const lines = stdout.trim().split("\n").filter((l) => l.length > 0);
    expect(lines.length).toBe(3);
    expect(lines[0]).toContain("run-broken-line");
    expect(lines[1]).toContain("run-running");
    expect(lines[2]).toContain("run-completed");
  });
});
