import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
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

const reaisRoot = join(import.meta.dir, "fixtures", "runs-reais");
const reaisDir = join(reaisRoot, ".ai", "runs");
const runReal = "20261004T230900-ad4f55";
const runVazio = "20260920T193145-87731a";

interface ReportReal {
  outcome: string;
  phases: string[];
  spend: { usdEquivalent: number; tokens: number; elapsedS: number; cacheHitRate: number };
}

describe("readRun com dados reais do hx", () => {
  test("ts numérico (segundos com fração) vira texto ISO 8601 em startedAt/endedAt", () => {
    const summary = readRun(join(reaisDir, runReal));
    expect(summary.startedAt).toBe("2026-10-04T23:09:00.960Z");
    expect(summary.endedAt).toBe("2026-10-04T23:11:58.250Z");
  });

  test("lastEventAt é o horário do último evento do run (base do estado parado)", () => {
    const summary = readRun(join(reaisDir, runReal));
    expect(summary.lastEventAt).toBe("2026-10-04T23:11:58.250Z");
  });

  test("ts em texto ISO continua aceito e sai normalizado em ISO", () => {
    const summary = readRun(join(runsDir, "run-completed"));
    expect(typeof summary.startedAt).toBe("string");
    expect(summary.startedAt).toBe(new Date(summary.startedAt as string).toISOString());
  });

  test("run real traz outcome, fases e gasto iguais aos do report.json", () => {
    const report = JSON.parse(readFileSync(join(reaisDir, runReal, "report.json"), "utf8")) as ReportReal;
    const summary = readRun(join(reaisDir, runReal));
    expect(summary.outcome).toBe("completed");
    expect(summary.outcome).toBe(report.outcome);
    expect(summary.phases).toEqual(["IMPLEMENT", "VALIDATE", "REVIEW"]);
    expect(summary.phases).toEqual(report.phases);
    expect(summary.usdEquivalent).toBe(report.spend.usdEquivalent);
    expect(summary.tokens).toBe(report.spend.tokens);
    expect(summary.elapsedS).toBe(report.spend.elapsedS);
    expect(summary.cacheHitRate).toBe(report.spend.cacheHitRate);
    expect(summary.warnings).toEqual([]);
  });

  test("pasta de run vazia sai com outcome empty e um aviso, não running", () => {
    const summary = readRun(join(reaisDir, runVazio));
    expect(summary.outcome).toBe("empty");
    expect(summary.warnings.length).toBe(1);
    expect(summary.startedAt).toBeNull();
    expect(summary.usdEquivalent).toBe(0);
  });

  test("report.json malformado gera aviso e o resumo cai para os eventos", () => {
    const tmp = mkdtempSync(join(tmpdir(), "obs-runs-"));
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
      const summary = readRun(dir);
      expect(summary.warnings.length).toBe(1);
      expect(summary.warnings[0]).toContain("report.json");
      expect(summary.outcome).toBe("failed");
      expect(summary.usdEquivalent).toBe(0.25);
      expect(summary.tokens).toBe(42);
      expect(summary.elapsedS).toBe(59.04);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("readRun com run agêntico (--agentic)", () => {
  const dir = join(reaisRoot, "agentico");

  test("tarefa, início e desfecho vêm de agentic_run_start/agentic_run_end", () => {
    const summary = readRun(dir);
    expect(summary.task.startsWith("Tarefa F3d-2b: ")).toBe(true);
    expect(summary.startedAt).toBe("2026-10-05T19:58:27.720Z");
    expect(summary.endedAt).toBe("2026-10-05T20:16:52.330Z");
    expect(summary.outcome).toBe("completed");
    expect(summary.usdEquivalent).toBe(2.44945);
    expect(summary.warnings).toEqual([]);
  });

  test("sem report.json, o desfecho e o gasto vêm do agentic_run_end", () => {
    const tmp = mkdtempSync(join(tmpdir(), "obs-runs-"));
    try {
      const run = join(tmp, "run-agentico");
      mkdirSync(run);
      const start = JSON.stringify({ kind: "agentic_run_start", ts: 1791230307.72, task: "# Tarefa Y\n\ncorpo" });
      const end = JSON.stringify({
        kind: "agentic_run_end",
        ts: 1791231412.33,
        outcome: "failed",
        spend: { usdEquivalent: 1.5, tokens: 10 },
      });
      writeFileSync(join(run, "events.jsonl"), `${start}\n${end}\n`);
      const summary = readRun(run);
      expect(summary.task).toBe("Tarefa Y");
      expect(summary.outcome).toBe("failed");
      expect(summary.usdEquivalent).toBe(1.5);
      expect(summary.endedAt).toBe("2026-10-05T20:16:52.330Z");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("listRuns com dados reais do hx", () => {
  test("ordena pelo início; sem run_start usa a data do runId", () => {
    const summaries = listRuns(reaisRoot);
    expect(summaries.map((s) => s.runId)).toEqual([runReal, runVazio]);
  });

  test("run sem run_start é ordenado pela data do runId, entre runs com run_start", () => {
    const tmp = mkdtempSync(join(tmpdir(), "obs-runs-"));
    try {
      const runs = join(tmp, ".ai", "runs");
      // sem eventos: usa o runId (2026-10-04T23:10:00Z), entre os dois com run_start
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
});

describe("listRuns varre worktrees git", () => {
  function mkRun(root: string, id: string, ts: number): void {
    const dir = join(root, ".ai", "runs", id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "events.jsonl"), `${JSON.stringify({ kind: "run_start", ts, task: id })}\n`);
  }

  test("runs dos worktrees entram com worktree (basename) e branch; detached => null", () => {
    const base = mkdtempSync(join(tmpdir(), "obs-wt-"));
    try {
      const main = join(base, "observatorio");
      const f5a = join(base, "observatorio-f5a");
      const det = join(base, "observatorio-det");
      mkRun(main, "20261004T100000-aaaaaa", 1791108000);
      mkRun(f5a, "20261004T120000-bbbbbb", 1791115200);
      mkRun(det, "20261004T110000-cccccc", 1791111600);
      const porcelain =
        `worktree ${main}\nHEAD 1111\nbranch refs/heads/main\n\n` +
        `worktree ${f5a}\nHEAD 2222\nbranch refs/heads/feat/f5a\n\n` +
        `worktree ${det}\nHEAD 3333\ndetached\n`;
      const calls: string[][] = [];
      const git = (cmd: string[]): string | null => {
        calls.push(cmd);
        return porcelain;
      };
      const runs = listRuns(main, git);
      expect(calls[0]).toEqual(["git", "-C", main, "worktree", "list", "--porcelain"]);
      expect(runs.map((r) => [r.runId, r.worktree, r.branch])).toEqual([
        ["20261004T120000-bbbbbb", "observatorio-f5a", "feat/f5a"],
        ["20261004T110000-cccccc", "observatorio-det", null],
        ["20261004T100000-aaaaaa", "observatorio", "main"],
      ]);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("falha do git (null ou exceção) => só a raiz, com worktree = basename da raiz", () => {
    const base = mkdtempSync(join(tmpdir(), "obs-wt-"));
    try {
      const main = join(base, "observatorio");
      mkRun(main, "20261004T100000-aaaaaa", 1791108000);
      mkRun(join(base, "outro"), "20261004T120000-bbbbbb", 1791115200);
      for (const git of [
        () => null,
        () => {
          throw new Error("sem git");
        },
      ]) {
        const runs = listRuns(main, git);
        expect(runs.map((r) => [r.runId, r.worktree, r.branch])).toEqual([["20261004T100000-aaaaaa", "observatorio", null]]);
      }
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("chamada sem git injetado continua válida (pasta sem .git = só a raiz)", () => {
    const summaries = listRuns(fixturesRoot);
    expect(summaries.every((s) => s.worktree === basename(fixturesRoot) && s.branch === null)).toBe(true);
  });
});

describe("cli", () => {
  test("bun src/cli.ts runs <raiz> com runs reais roda sem erro e imprime as duas linhas", () => {
    const result = Bun.spawnSync(["bun", join(import.meta.dir, "..", "src", "cli.ts"), "runs", reaisRoot]);
    expect(result.exitCode).toBe(0);
    const lines = result.stdout.toString().trim().split("\n").filter((l) => l.length > 0);
    expect(lines.length).toBe(2);
    expect(lines[0]).toContain(runReal);
    expect(lines[0]).toContain("completed");
    expect(lines[1]).toContain(runVazio);
    expect(lines[1]).toContain("empty");
  });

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

describe("readRun de run em andamento (sem run_end)", () => {
  // Fixture real recortada de um run agêntico em curso: agentic_run_start + 2 llm_call, sem fim.
  test("custo, tokens e duração saem da soma dos llm_call até agora (não 0)", () => {
    const src = join(import.meta.dir, "fixtures", "runs-reais", "payload");
    const dir = join(mkdtempSync(join(tmpdir(), "obs-andamento-")), "20261005T195827-4daede");
    mkdirSync(dir, { recursive: true });
    const linhas = readFileSync(join(src, "events.jsonl"), "utf8").trim().split("\n");
    writeFileSync(join(dir, "events.jsonl"), `${linhas.join("\n")}\n`);
    const eventos = linhas.map((l) => JSON.parse(l) as Record<string, number | string>);
    const chamadas = eventos.filter((e) => e.kind === "llm_call");
    const usd = chamadas.reduce((s, e) => s + Number(e.usd), 0);
    const tokens = chamadas.reduce((s, e) => s + Number(e.inTokens) + Number(e.outTokens), 0);

    const r = readRun(dir);
    expect(r.outcome).toBe("running");
    expect(chamadas.length).toBe(2);
    expect(r.usdEquivalent).toBeCloseTo(usd, 6);
    expect(r.usdEquivalent).toBeGreaterThan(0);
    expect(r.tokens).toBe(tokens);
    expect(r.elapsedS).toBeCloseTo(Number(eventos.at(-1)?.ts) - Number(eventos[0]?.ts), 3);
    rmSync(dirname(dir), { recursive: true, force: true });
  });
});
