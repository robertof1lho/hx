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
  SAME_FAMILY_ACCEPTED,
  integrateRun,
  integrationRefusal,
  integrationWarnings,
  runBaseline,
} from "../../src/orchestrator/integrate.ts";
import { fakeRunner, ghCalls } from "../github/fixtures.ts";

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

// ADR-0030, emenda 2026-10-14: juiz Claude por `family_guard = "model"` com o painel de outra
// família (ADR-0043) aprovado integra. ADR-0044, emenda 2026-10-21: sem painel, o operador que
// fixou `family_guard = "model"` aceitou a revisão da mesma família — integra com o aviso
// `same_family_review_accepted`; com `prefer`/`strict` (ou sem a chave) recusa como antes (C11).
test("family_guard = model: revisão da mesma família integra com aviso; sem a chave, recusa", () => {
  const cfg = { reviewEnabled: true, gates: [{ name: "t", cmd: "true" }] };
  const base: IntegrationReport = {
    runId: "r",
    outcome: "completed",
    runDir: "/nao-usado",
    review: { status: "approved" },
    familyDegraded: [{ agent: "reviewer", model: "claude-opus-5-5", reason: "family_guard_model" }],
  };
  expect(integrationRefusal(base, cfg)?.reason).toBe("review_degraded");
  for (const familyGuard of ["prefer", "strict"] as const)
    expect(integrationRefusal(base, { ...cfg, familyGuard })?.reason).toBe("review_degraded");
  const model = { ...cfg, familyGuard: "model" as const };
  expect(integrationRefusal(base, model)).toBeUndefined();
  expect(integrationWarnings(base, model)).toEqual([SAME_FAMILY_ACCEPTED]);
  // revisão reprovada continua reprovada, mesma família ou não
  expect(integrationRefusal({ ...base, review: { status: "rejected" } }, model)?.reason).toBe(
    "review_not_approved",
  );
  const comPainel = {
    ...base,
    reviewPanels: [
      { judges: ["claude-opus-5-5", "gemini-3-flash"], verdicts: ["approved", "approved"] },
    ],
  };
  expect(integrationRefusal(comPainel, cfg)).toBeUndefined();
  expect(integrationWarnings(comPainel, model)).toEqual([]);
});

test("family_guard = model: COMPLETE só por critério não verificável segue sem integrar", () => {
  const dir = mkdtempSync(join(tmpdir(), "hx-integrate-d3m-"));
  dirs.push(dir);
  const cfg = {
    reviewEnabled: true,
    gates: [{ name: "t", cmd: "true" }],
    familyGuard: "model" as const,
  };
  const report: IntegrationReport = {
    runId: "r",
    outcome: "completed",
    runDir: dir,
    managerIterations: 2,
    familyDegraded: [{ agent: "completion-judge" }],
  };
  new EventLog(dir).emit("completion_judge", { verdict: "COMPLETE", judgeVerdict: "INCOMPLETE" });
  expect(integrationRefusal(report, cfg)?.reason).toBe("review_not_approved");
});

test("integração com aviso de mesma família: o aviso vai ao report e ao integrate_start", async () => {
  const env = await setup();
  env.cfg = { ...env.cfg, familyGuard: "model" };
  const r = await integrate(
    env,
    { familyDegraded: [{ agent: "reviewer", reason: "family_guard_model" }] },
    { inUse: () => false },
  );
  expect(r.status).toBe("integrated");
  expect(r.warnings).toEqual([SAME_FAMILY_ACCEPTED]);
  const archived = join(env.main, ".ai", "runs", env.runId);
  const start = readFileSync(join(archived, "events.jsonl"), "utf8")
    .split("\n")
    .find((l) => l.includes('"integrate_start"'));
  expect(start).toContain(SAME_FAMILY_ACCEPTED);
});

const WRITTEN = {
  title: "feat(integrate): arquivo da funcionalidade",
  body: "## Resumo\nAdiciona feature.txt.\n\n## Critérios\n| # | Critério | Evidência |",
};

test("push: o corpo do merge --no-ff é o texto do pr-writer (com os fatos do git)", async () => {
  const env = await setup();
  const seen: unknown[] = [];
  const r = await integrate(
    env,
    {},
    {
      inUse: () => false,
      writer: async (input) => {
        seen.push(input);
        return WRITTEN;
      },
    },
  );
  expect(r.status).toBe("integrated");
  expect(r.text).toBe("writer");
  const msg = await ok(env.base, ["--git-dir", env.remote, "log", "-1", "--format=%B", "main"]);
  expect(msg.split("\n")[0]).toBe(`Merge branch 'feat' (hx run ${env.runId})`);
  expect(msg).toContain(WRITTEN.title);
  expect(msg).toContain("## Resumo");
  const input = seen[0] as { mode: string; diffStat: string; commits: string; task: string };
  expect(input.mode).toBe("merge");
  expect(input.diffStat).toContain("feature.txt");
  expect(input.commits).toContain("Add the feature file");
  expect(input.task).toBe("Add the feature file");
});

test("push: pr-writer que falha não segura a entrega (merge só com o assunto)", async () => {
  const env = await setup();
  const r = await integrate(
    env,
    {},
    {
      inUse: () => false,
      writer: async () => {
        throw new Error("modelo indisponível");
      },
    },
  );
  expect(r.status).toBe("integrated");
  expect(r.text).toBe("fallback");
  expect(r.writerError).toContain("modelo indisponível");
  const msg = await ok(env.base, ["--git-dir", env.remote, "log", "-1", "--format=%B", "main"]);
  expect(msg).toBe(`Merge branch 'feat' (hx run ${env.runId})`);
});

const PR_URL = "https://github.invalid/o/r/pull/42";

async function integratePr(env: Env, draft: boolean, writer: IntegrateDeps["writer"]) {
  env.cfg = { ...env.cfg, integrate: { ...env.cfg.integrate, delivery: "pr", draft } };
  const fake = fakeRunner(env.feat, (argv) =>
    argv[1] === "pr" ? { stdout: `${PR_URL}\n` } : undefined,
  );
  const before = await remoteMain(env);
  const r = await integrate(env, {}, { inUse: () => false, run: fake.run, writer });
  return { r, calls: fake.calls, before };
}

test("pr: empurra a branch do run e abre PR (não rascunho) com o título e corpo do pr-writer", async () => {
  const env = await setup();
  const { r, calls, before } = await integratePr(env, false, async () => WRITTEN);
  expect(r.status).toBe("pr_opened");
  expect(r.delivery).toBe("pr");
  expect(r.pr).toEqual({ url: PR_URL, draft: false, base: "main" });
  expect(r.text).toBe("writer");
  // o alvo não recebe nada; a branch do run está no remoto
  expect(await remoteMain(env)).toBe(before);
  expect(await ok(env.base, ["--git-dir", env.remote, "rev-parse", "feat"])).toBe(
    await ok(env.feat, ["rev-parse", "HEAD"]),
  );
  const [create] = ghCalls(calls, "gh", "pr", "create");
  expect(create?.argv).not.toContain("--draft");
  expect(create?.argv[create.argv.indexOf("--title") + 1]).toBe(WRITTEN.title);
  expect(create?.argv[create.argv.indexOf("--base") + 1]).toBe("main");
  expect(create?.stdin).toContain("## Resumo");
  // worktree e branch do run ficam até o PR ser mesclado
  expect(existsSync(env.feat)).toBe(true);
  expect(r.cleanup).toBeUndefined();
  expect(events(env.runDir)).toContain("integrate_pr_opened");
  const saved = JSON.parse(readFileSync(join(env.runDir, "report.json"), "utf8"));
  expect(saved.integration.pr.url).toBe(PR_URL);
});

test("pr: draft = true abre rascunho; pr-writer que falha cai no corpo do report", async () => {
  const env = await setup();
  const { r, calls } = await integratePr(env, true, async () => {
    throw new Error("sem cota");
  });
  expect(r.status).toBe("pr_opened");
  expect(r.pr?.draft).toBe(true);
  expect(r.text).toBe("fallback");
  expect(r.writerError).toContain("sem cota");
  const [create] = ghCalls(calls, "gh", "pr", "create");
  expect(create?.argv).toContain("--draft");
  expect(create?.argv[create.argv.indexOf("--title") + 1]).toBe("Add the feature file");
  expect(create?.stdin).toContain(`Relatório do run \`${env.runId}\``);
  expect(create?.stdin).toContain("**Revisão:** approved");
});

test("pr: falha do gh é integrate_failed, sem PR", async () => {
  const env = await setup();
  env.cfg = { ...env.cfg, integrate: { ...env.cfg.integrate, delivery: "pr" } };
  const fake = fakeRunner(env.feat, (argv) =>
    argv[1] === "auth" ? { code: 1, stderr: "not logged in" } : undefined,
  );
  const r = await integrate(env, {}, { run: fake.run });
  expect(r.status).toBe("failed");
  expect(r.reason).toBe("pr_failed");
  expect(ghCalls(fake.calls, "gh", "pr")).toEqual([]);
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
  // emenda 2026-10-21: delivery (padrão push) e draft (padrão false)
  expect(DEFAULT_INTEGRATE).toMatchObject({ delivery: "push", draft: false });
  expect(integrateFromToml({ enabled: true })).toMatchObject({ delivery: "push", draft: false });
  expect(integrateFromToml({ delivery: "pr", draft: true })).toMatchObject({
    delivery: "pr",
    draft: true,
  });
  expect(() => integrateFromToml({ delivery: "merge" })).toThrow("[integrate].delivery");
  expect(() => integrateFromToml({ draft: "yes" })).toThrow("[integrate].draft");
});
