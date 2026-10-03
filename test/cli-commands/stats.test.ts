import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  collectKeepRate,
  collectStats,
  formatKeepRate,
  formatStats,
  parseSince,
} from "../../src/cli-commands/stats.ts";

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

// ---- Q39: Keep Rate dos commits da tool `commit` ----------------------------

const DAY = 86_400;
const nowSec = () => Math.floor(Date.now() / 1000);

function git(cwd: string, at: number, ...args: string[]): string {
  const r = Bun.spawnSync(
    ["git", "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
    {
      cwd,
      env: {
        ...process.env,
        GIT_AUTHOR_DATE: `${at} +0000`,
        GIT_COMMITTER_DATE: `${at} +0000`,
      },
    },
  );
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString().trim();
}

/** Repo com 2 commits de agente (A: 4 linhas, B: 2 linhas) e commits humanos depois. */
function keepFixture(): { root: string; runs: string; t: number } {
  const root = mkdtempSync(join(tmpdir(), "hx-keep-"));
  const t = nowSec() - 10 * DAY;
  git(root, t, "init", "-q");
  writeFileSync(join(root, "a.txt"), "a1\na2\na3\na4\n");
  git(root, t, "add", "-A");
  git(root, t, "commit", "-q", "-m", "feat: a");
  writeFileSync(join(root, "b.txt"), "b1\nb2\n");
  git(root, t + 100, "add", "-A");
  git(root, t + 100, "commit", "-q", "-m", "feat: b\n\ncorpo longo");
  // humano: reescreve 1 linha de a.txt, apaga b.txt, adiciona 10 linhas próprias
  writeFileSync(join(root, "a.txt"), "a1\nA2\na3\na4\n");
  git(root, t + 200, "rm", "-q", "b.txt");
  writeFileSync(join(root, "h.txt"), "h\n".repeat(10));
  git(root, t + 200, "add", "-A");
  git(root, t + 200, "commit", "-q", "-m", "humano");
  const runs = join(root, ".ai", "runs");
  mkdirSync(join(runs, "r1"), { recursive: true });
  writeFileSync(
    join(runs, "r1", "events.jsonl"),
    jsonl([
      { kind: "run_start", ts: t - 5 },
      { kind: "commit_done", ts: t + 0.5, message: "feat: a" },
      { kind: "commit_done", ts: t + 100.5, message: "feat: b\n\ncorpo longo" },
      { kind: "commit_done", ts: t + 150, message: "commit que sumiu do histórico" },
    ]),
  );
  return { root, runs, t };
}

test("Q39.1: keep rate = linhas dos commits da tool commit ainda no HEAD (git blame)", () => {
  const { root, runs } = keepFixture();
  const k = collectKeepRate(runs, root, {});
  expect(k.commitEvents).toBe(3);
  expect(k.matched).toBe(2);
  expect(k.linesAdded).toBe(6);
  expect(k.linesKept).toBe(3); // a: 3 de 4; b: 0 de 2; h.txt (humano) fica de fora
  expect(k.keepRate).toBeCloseTo(0.5, 9);
  expect(k.commits.map((c) => [c.added, c.kept])).toEqual([
    [4, 3],
    [2, 0],
  ]);
  expect(formatKeepRate(k)).toContain("keep rate: 50.0%");
});

test("Q39.1: --since descarta commit_done fora da janela; sem commit o keep rate é null", () => {
  const { root, runs } = keepFixture();
  // janela de 5 dias: os commits (10 dias atrás) ficam fora
  const k = collectKeepRate(runs, root, { sinceSeconds: 5 * DAY });
  expect(k.commitEvents).toBe(0);
  expect(k.keepRate).toBeNull();
  expect(formatKeepRate(k)).toContain("sem commits");
  // janela de 30 dias inclui
  expect(collectKeepRate(runs, root, { sinceSeconds: 30 * DAY }).matched).toBe(2);
});

test("Q39.1: parseSince aceita h, d, w e rejeita lixo", () => {
  expect(parseSince("12h")).toBe(12 * 3600);
  expect(parseSince("30d")).toBe(30 * DAY);
  expect(parseSince("2w")).toBe(14 * DAY);
  expect(() => parseSince("30")).toThrow();
  expect(() => parseSince("abc")).toThrow();
  expect(() => parseSince("0d")).toThrow();
});

test("Q39.1: hx stats --keep-rate --since 30d imprime e emite JSON", async () => {
  const { root } = keepFixture();
  const p = Bun.spawn([BUN, "run", CLI, "stats", "--keep-rate", "--since", "30d", "--root", root], {
    stdout: "pipe",
  });
  expect(await p.exited).toBe(0);
  const out = await new Response(p.stdout).text();
  expect(out).toContain("keep rate: 50.0%");
  expect(out).toContain("diretórios:"); // as estatísticas habituais seguem presentes
  const pj = Bun.spawn(
    [BUN, "run", CLI, "stats", "--json", "--keep-rate", "--since", "30d", "--root", root],
    { stdout: "pipe" },
  );
  expect(await pj.exited).toBe(0);
  const j = JSON.parse(await new Response(pj.stdout).text());
  expect(j.keepRate.linesKept).toBe(3);
  expect(j.keepRate.linesAdded).toBe(6);
}, 15_000);

test("Q39.1: --since sem --keep-rate e janela inválida saem com erro", async () => {
  const { root } = keepFixture();
  for (const a of [
    ["--since", "30d"],
    ["--keep-rate", "--since", "xx"],
  ]) {
    const p = Bun.spawn([BUN, "run", CLI, "stats", ...a, "--root", root], { stderr: "pipe" });
    expect(await p.exited).toBe(1);
    expect((await new Response(p.stderr).text()).length).toBeGreaterThan(0);
  }
}, 15_000);

test("Q39.1: fora de um repo git não quebra (0 commits casados)", () => {
  const root = mkdtempSync(join(tmpdir(), "hx-keep-nogit-"));
  const runs = join(root, "runs", "r1");
  mkdirSync(runs, { recursive: true });
  writeFileSync(
    join(runs, "events.jsonl"),
    jsonl([{ kind: "commit_done", ts: nowSec(), message: "x" }]),
  );
  const k = collectKeepRate(join(root, "runs"), root, {});
  expect(k.commitEvents).toBe(1);
  expect(k.matched).toBe(0);
  expect(k.keepRate).toBeNull();
});

function runWithReport(spend: Record<string, unknown>): string {
  const root = mkdtempSync(join(tmpdir(), "hx-stats-cost-"));
  const runs = join(root, ".ai", "runs");
  mkdirSync(join(runs, "r"), { recursive: true });
  writeFileSync(join(runs, "r", "report.json"), JSON.stringify({ outcome: "completed", spend }));
  return runs;
}

test("Q06.14: stats lê spend.usdEquivalent (equivalente de API total) de reports novos", () => {
  const s = collectStats(
    runWithReport({ usd: 0.084, usdSubscription: 0, usdEquivalent: 0.084, usdKnown: true }),
  );
  expect(s.totals.usdEquivalent).toBeCloseTo(0.084, 9);
});

test("Q06.14: report antigo (sem usdSubscription) soma usd + usdEquivalent legado", () => {
  // Antes da emenda, usdEquivalent era só a estimativa de `claude -p`; usd era o modelo.
  const s = collectStats(runWithReport({ usd: 0.084, usdEquivalent: 0 }));
  expect(s.totals.usdEquivalent).toBeCloseTo(0.084, 9);
  const s2 = collectStats(runWithReport({ usd: 0.1, usdEquivalent: 0.4 }));
  expect(s2.totals.usdEquivalent).toBeCloseTo(0.5, 9);
});

test("Q06.15: stats conta runs com preço desconhecido e o formato avisa que é piso", () => {
  const s = collectStats(runWithReport({ usd: 0, usdEquivalent: 0, usdKnown: false }));
  expect(s.totals.usdUnknownRuns).toBe(1);
  expect(formatStats(s)).toContain("sem preço");
  const ok = collectStats(runWithReport({ usd: 1, usdEquivalent: 1, usdKnown: true }));
  expect(ok.totals.usdUnknownRuns).toBe(0);
  expect(formatStats(ok)).not.toContain("sem preço");
});

// ---- S1b: Keep Rate casa por sha (commit_done novo) e por mensagem (legado) ---

/** keepFixture com os `commit_done` reescritos por `mk(shaA, shaB)`. */
function keepFixtureWith(mk: (shaA: string, shaB: string, t: number) => object[]): {
  root: string;
  runs: string;
} {
  const { root, runs, t } = keepFixture();
  const shas = git(root, t, "log", "--reverse", "--format=%H").split("\n");
  writeFileSync(join(runs, "r1", "events.jsonl"), jsonl(mk(shas[0]!, shas[1]!, t)));
  return { root, runs };
}

test("S1b.4: commit_done com sha casa por sha, ignorando mensagem e janela de tempo", () => {
  const { root, runs } = keepFixtureWith((a, b, t) => [
    // mensagem divergente e ts a 3 dias do commit: só o sha pode casar
    { kind: "commit_done", ts: t + 3 * DAY, message: "mensagem editada depois", sha: a },
    { kind: "commit_done", ts: t - 2 * DAY, message: "", sha: b },
  ]);
  const k = collectKeepRate(runs, root, {});
  expect(k.commitEvents).toBe(2);
  expect(k.matched).toBe(2);
  expect(k.commits.map((c) => [c.added, c.kept]).sort()).toEqual([
    [2, 0],
    [4, 3],
  ]);
  expect(k.keepRate).toBeCloseTo(0.5, 9);
});

test("S1b.5: run antigo (commit_done sem sha) continua casando por mensagem e janela", () => {
  const { root, runs } = keepFixtureWith((_a, _b, t) => [
    { kind: "commit_done", ts: t + 0.5, message: "feat: a" },
    { kind: "commit_done", ts: t + 100.5, message: "feat: b\n\ncorpo longo" },
  ]);
  const k = collectKeepRate(runs, root, {});
  expect([k.commitEvents, k.matched, k.linesAdded, k.linesKept]).toEqual([2, 2, 6, 3]);
});

test("S1b.6: sha fora do histórico do HEAD (reescrito) não casa, nem por mensagem", () => {
  const { root, runs } = keepFixtureWith((_a, _b, t) => [
    // a mensagem e a janela casariam com "feat: a"; o sha desconhecido manda
    { kind: "commit_done", ts: t + 0.5, message: "feat: a", sha: "f".repeat(40) },
  ]);
  const k = collectKeepRate(runs, root, {});
  expect(k.commitEvents).toBe(1);
  expect(k.matched).toBe(0);
  expect(k.keepRate).toBeNull();
});

test("S1b.7: runs mistos — evento com sha e evento legado não consomem o mesmo commit", () => {
  const { root, runs } = keepFixtureWith((a, _b, t) => [
    { kind: "commit_done", ts: t + 0.5, message: "feat: a", sha: a },
    { kind: "commit_done", ts: t + 1, message: "feat: a" }, // legado: o commit já é do evento com sha
    { kind: "commit_done", ts: t + 100.5, message: "feat: b\n\ncorpo longo" }, // legado casa com B
  ]);
  const k = collectKeepRate(runs, root, {});
  expect(k.commitEvents).toBe(3);
  expect(k.matched).toBe(2);
  expect(k.commits.length).toBe(2);
  expect(new Set(k.commits.map((c) => c.sha)).size).toBe(2);
});
