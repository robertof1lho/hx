// ADR-0044: integração determinística de um run aprovado — merge --no-ff num worktree isolado,
// portões no resultado, push do alvo e limpeza; qualquer condição não cumprida deixa o remoto
// intocado e o motivo no report.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Config, loadConfig } from "../../src/config/index.ts";
import { DEFAULT_INTEGRATE, integrateFromToml } from "../../src/config/sections.ts";
import { EventLog } from "../../src/kernel/events.ts";
import { git } from "../../src/operations/worktree.ts";
import {
  type IntegrateDeps,
  type IntegrationReport,
  integrateRun,
  integrationRefusal,
  runBaseline,
} from "../../src/orchestrator/integrate.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const ID = ["-c", "user.name=t", "-c", "user.email=t@t"];

async function ok(cwd: string, args: string[]): Promise<string> {
  const r = await git(cwd, [...ID, ...args]);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/** Remoto bare, checkout principal em `main` e o worktree do run na branch `feat`. */
async function setup() {
  const base = mkdtempSync(join(tmpdir(), "hx-integrate-"));
  dirs.push(base);
  const remote = join(base, "remote.git");
  const main = join(base, "main");
  const feat = join(base, "feat");
  await ok(base, ["init", "-q", "--bare", "-b", "main", remote]);
  await ok(base, ["init", "-q", "-b", "main", main]);
  writeFileSync(join(main, "a.txt"), "a\n");
  writeFileSync(join(main, ".gitignore"), ".ai/runs/\nnode_modules/\n");
  await ok(main, ["add", "-A"]);
  await ok(main, ["commit", "-qm", "init"]);
  await ok(main, ["remote", "add", "origin", remote]);
  await ok(main, ["push", "-q", "origin", "main"]);
  await ok(main, ["fetch", "-q", "origin"]);
  await ok(main, ["worktree", "add", "-q", "-b", "feat", feat, "main"]);
  const marker = join(base, "gates.log");
  const cfg: Config = {
    ...(await loadConfig(feat)),
    gates: [{ name: "feature", cmd: `test -f feature.txt && pwd >> ${marker}` }],
    operations: { ...(await loadConfig(feat)).operations, backend: "local" },
    git: { name: "t", email: "t@t" },
    integrate: { ...DEFAULT_INTEGRATE, enabled: true },
  };
  const runId = "20261014T000000-abc123";
  const runDir = join(feat, ".ai", "runs", runId);
  mkdirSync(runDir, { recursive: true });
  const report: IntegrationReport = {
    runId,
    outcome: "completed",
    runDir,
    validation: "feature=ok",
    review: { status: "approved" },
  };
  writeFileSync(join(runDir, "report.json"), JSON.stringify(report));
  return { base, remote, main, feat, marker, cfg, report, runId, runDir };
}

type Env = Awaited<ReturnType<typeof setup>>;

const remoteMain = (env: Env) => ok(env.base, ["--git-dir", env.remote, "rev-parse", "main"]);
const events = (runDir: string) =>
  readFileSync(join(runDir, "events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => (JSON.parse(l) as { kind: string }).kind);

async function integrate(
  env: Env,
  over: Partial<IntegrationReport> = {},
  deps?: IntegrateDeps,
  work: () => void = () => {},
) {
  const baseline = await runBaseline(env.feat);
  // o "trabalho do run": arquivo novo, ainda não commitado (como o `implement` deixa)
  writeFileSync(join(env.feat, "feature.txt"), "feature\n");
  work();
  return integrateRun({
    cfg: env.cfg,
    report: { ...env.report, ...over },
    baseline,
    log: new EventLog(env.runDir),
    task: "Add the feature file",
    ...(deps ? { deps } : {}),
  });
}

test("I1: run aprovado e verde → merge --no-ff, portões no resultado, push e limpeza", async () => {
  const env = await setup();
  const r = await integrate(env, {}, { inUse: () => false });

  expect(r.status).toBe("integrated");
  expect(r.pushed).toBe(true);
  // merge --no-ff no remoto: dois pais, a mensagem nomeia a branch e o run
  const sha = await remoteMain(env);
  expect(sha).toBe(r.mergeCommit as string);
  const parents = await ok(env.base, ["--git-dir", env.remote, "log", "-1", "--format=%P", "main"]);
  expect(parents.split(" ")).toHaveLength(2);
  const subject = await ok(env.base, ["--git-dir", env.remote, "log", "-1", "--format=%s", "main"]);
  expect(subject).toContain("Merge branch 'feat'");
  expect(await ok(env.base, ["--git-dir", env.remote, "show", "main:feature.txt"])).toBe("feature");
  // o commit do trabalho pendente passou pelos portões (ferramenta commit) e o merge também:
  // duas linhas no marcador, a segunda no worktree da integração
  const ran = readFileSync(env.marker, "utf8").trim().split("\n");
  expect(ran).toHaveLength(2);
  expect(ran[1]).toContain("integrate-");
  // worktree e branch do run removidos; o run arquivado no checkout principal
  expect(existsSync(env.feat)).toBe(false);
  expect(
    (await git(env.main, ["rev-parse", "--verify", "--quiet", "refs/heads/feat"])).code,
  ).not.toBe(0);
  expect(r.cleanup?.runWorktree).toBe("removed");
  expect(r.cleanup?.branch).toBe("deleted");
  const archived = join(env.main, ".ai", "runs", env.runId);
  expect(r.cleanup?.archivedRunDir).toBe(archived);
  const saved = JSON.parse(readFileSync(join(archived, "report.json"), "utf8"));
  expect(saved.integration.status).toBe("integrated");
  expect(events(archived)).toEqual(
    expect.arrayContaining([
      "integrate_start",
      "commit_done",
      "integrate_merged",
      "integrate_gates",
      "integrate_pushed",
      "integrate_cleanup",
    ]),
  );
  // nenhum worktree de integração sobrando
  expect(await ok(env.main, ["worktree", "list"])).not.toContain("hx-worktrees");
});

const refusals: [string, Partial<IntegrationReport>, string][] = [
  ["portão vermelho", { validation: "feature=FALHOU" }, "gates_red"],
  ["revisão reprovada", { review: { status: "rejected" } }, "review_not_approved"],
  ["revisão inconclusiva", { review: { status: "inconclusive" } }, "review_not_approved"],
  ["revisão desligada", { review: { status: "disabled" } }, "review_disabled"],
  ["sem revisor", { review: { status: "skipped" } }, "review_disabled"],
  ["run não concluído", { outcome: "halted_unreviewed" }, "not_completed"],
  ["juiz degradado sem painel", { familyDegraded: [{ agent: "reviewer" }] }, "review_degraded"],
];

for (const [name, over, reason] of refusals) {
  test(`I2: ${name} → recusa, sem push, motivo no report`, async () => {
    const env = await setup();
    const before = await remoteMain(env);
    const r = await integrate(env, over);
    expect(r.status).toBe("refused");
    expect(r.reason).toBe(reason);
    expect(r.pushed).toBe(false);
    expect(await remoteMain(env)).toBe(before);
    expect(existsSync(env.feat)).toBe(true);
    const saved = JSON.parse(readFileSync(join(env.runDir, "report.json"), "utf8"));
    expect(saved.integration.reason).toBe(reason);
    expect(events(env.runDir)).toContain("integrate_failed");
  });
}

test("I2: revisão desligada no config (--no-review) recusa mesmo com status approved", async () => {
  const env = await setup();
  env.cfg = { ...env.cfg, reviewEnabled: false };
  const r = await integrate(env);
  expect(r.reason).toBe("review_disabled");
});

test("I2: portões vermelhos no resultado do merge → falha, remoto intocado", async () => {
  const env = await setup();
  const before = await remoteMain(env);
  const r = await integrate(
    env,
    {},
    {
      gates: async () => ({ passed: false, summary: "feature=FALHOU" }),
    },
  );
  expect(r.status).toBe("failed");
  expect(r.reason).toBe("gates_red_after_merge");
  expect(await remoteMain(env)).toBe(before);
  expect(existsSync(env.feat)).toBe(true);
  expect(await ok(env.main, ["worktree", "list"])).not.toContain("hx-worktrees");
});

test("I2: conflito → merge abortado, remoto intocado, integration_conflict", async () => {
  const env = await setup();
  // o alvo andou no remoto mexendo no mesmo arquivo que o run
  writeFileSync(join(env.main, "a.txt"), "main mudou\n");
  await ok(env.main, ["commit", "-qam", "main"]);
  await ok(env.main, ["push", "-q", "origin", "main"]);
  const before = await remoteMain(env);
  const r = await integrate(env, {}, undefined, () =>
    writeFileSync(join(env.feat, "a.txt"), "o run mudou\n"),
  );

  expect(r.status).toBe("integration_conflict");
  expect(r.conflicts).toEqual(["a.txt"]);
  expect(r.pushed).toBe(false);
  expect(await remoteMain(env)).toBe(before);
  expect(existsSync(env.feat)).toBe(true);
  expect(await ok(env.main, ["worktree", "list"])).not.toContain("hx-worktrees");
  expect(events(env.runDir)).toContain("integrate_conflict");
  const saved = JSON.parse(readFileSync(join(env.runDir, "report.json"), "utf8"));
  expect(saved.integration.status).toBe("integration_conflict");
});

test("I2: run na própria branch alvo ou com mudança anterior ao run → recusa", async () => {
  const env = await setup();
  writeFileSync(join(env.feat, "antes.txt"), "do operador\n");
  const r = await integrate(env);
  expect(r.reason).toBe("dirty_before_run");

  const onMain = await runBaseline(env.main);
  const r2 = await integrateRun({
    cfg: env.cfg,
    report: env.report,
    baseline: onMain,
    log: new EventLog(env.runDir),
  });
  expect(r2.reason).toBe("on_target");
});

test("--agentic: aprova só com o juiz de conclusão COMPLETE no events.jsonl", () => {
  const dir = mkdtempSync(join(tmpdir(), "hx-integrate-ag-"));
  dirs.push(dir);
  const cfg = { reviewEnabled: true, gates: [{ name: "t", cmd: "true" }] };
  const report: IntegrationReport = {
    runId: "r",
    outcome: "completed",
    runDir: dir,
    managerIterations: 3,
  };
  expect(integrationRefusal(report, cfg)?.reason).toBe("review_disabled");
  const log = new EventLog(dir);
  log.emit("completion_judge", { verdict: "INCOMPLETE" });
  expect(integrationRefusal(report, cfg)?.reason).toBe("review_not_approved");
  log.emit("completion_judge", { verdict: "COMPLETE" });
  expect(integrationRefusal(report, cfg)).toBeUndefined();
  expect(integrationRefusal(report, { ...cfg, gates: [] })?.reason).toBe("no_gates");
});

test("--agentic: COMPLETE só por critério não verificável (D3) completa o run mas não integra sozinho", () => {
  const dir = mkdtempSync(join(tmpdir(), "hx-integrate-d3-"));
  dirs.push(dir);
  const cfg = { reviewEnabled: true, gates: [{ name: "t", cmd: "true" }] };
  const report: IntegrationReport = {
    runId: "r",
    outcome: "completed",
    runDir: dir,
    managerIterations: 3,
  };
  new EventLog(dir).emit("completion_judge", { verdict: "COMPLETE", judgeVerdict: "INCOMPLETE" });
  const refusal = integrationRefusal(report, cfg);
  expect(refusal?.reason).toBe("review_not_approved");
  expect(refusal?.detail).toContain("INCOMPLETE");
});

// ADR-0030, emenda 2026-10-14: juiz Claude por `family_guard = "model"` não bloqueia sozinho —
// com o painel de outra família (ADR-0043) aprovado, integra; sem painel, recusa como antes (C11).
test("family_guard = model: juiz da família do main integra com painel, recusa sem", () => {
  const cfg = { reviewEnabled: true, gates: [{ name: "t", cmd: "true" }] };
  const base: IntegrationReport = {
    runId: "r",
    outcome: "completed",
    runDir: "/nao-usado",
    review: { status: "approved" },
    familyDegraded: [{ agent: "reviewer", model: "claude-opus-5-5", reason: "family_guard_model" }],
  };
  expect(integrationRefusal(base, cfg)?.reason).toBe("review_degraded");
  const comPainel = {
    ...base,
    reviewPanels: [
      { judges: ["claude-opus-5-5", "gemini-3-flash"], verdicts: ["approved", "approved"] },
    ],
  };
  expect(integrationRefusal(comPainel, cfg)).toBeUndefined();
});

test("I4: [integrate] desligado por padrão; require_review = false é recusado", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hx-integrate-cfg-"));
  dirs.push(dir);
  expect((await loadConfig(dir)).integrate).toEqual(DEFAULT_INTEGRATE);
  expect(DEFAULT_INTEGRATE.enabled).toBe(false);
  expect(integrateFromToml({ enabled: true, target: "trunk" })).toMatchObject({
    enabled: true,
    target: "trunk",
    remote: "origin",
    cleanup: true,
  });
  expect(() => integrateFromToml({ require_review: false })).toThrow("require_review");
  expect(() => integrateFromToml({ target: "--force" })).toThrow("[integrate].target");
  expect(() => integrateFromToml({ push: true })).toThrow("chave desconhecida");
});
