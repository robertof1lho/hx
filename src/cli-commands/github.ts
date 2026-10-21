// SPEC-0015 G1–G4: comandos de entrega pelo GitHub (`hx pr`, `hx fix-ci`) e as partes do
// `hx run` (`--issue`, `--pr`, `--close`). Toda operação passa pelo `gh` via `Runner` (D1).
import type { Config } from "../config/index.ts";
import { openDraftPr } from "../github/deliver.ts";
import { fixCi } from "../github/fix-ci.ts";
import { GithubError, ensureGh } from "../github/gh.ts";
import { type Issue, fetchIssue, issueTask, parseIssueNumber } from "../github/issue.ts";
import type { PrWriter } from "../github/pr-text.ts";
import { type IssueRef, type RunReport, loadRunReport } from "../github/report.ts";
import { type Runner, spawnRunner } from "../github/runner.ts";
import { buildOperations } from "../operations/factory.ts";
import { runGates } from "../validation/gates.ts";

/** Valor da flag `name` em `args` (o token seguinte), ou undefined. */
function flagValue(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

/** Erro de entrega → uma linha no stderr; o resto é bug e sobe. */
function reportError(e: unknown): number {
  if (e instanceof GithubError) {
    process.stderr.write(`hx: ${e.message}\n`);
    return 1;
  }
  throw e;
}

/** Issue e referência pedidas por `--issue <n>` e `--close` (undefined sem `--issue`). */
function issueRefOf(args: string[]): IssueRef | undefined {
  if (!args.includes("--issue")) return undefined;
  return { number: parseIssueNumber(flagValue(args, "--issue")), close: args.includes("--close") };
}

export interface IssueSeed {
  issue: Issue;
  ref: IssueRef;
  task: string;
}

/**
 * SPEC-0015 G3: `hx run --issue <n>` — lê a issue pelo `gh` e monta a tarefa TAREFA. Devolve
 * undefined sem `--issue`; erro de uso ou do `gh` vira `GithubError` (uma linha).
 */
export async function issueSeed(
  args: string[],
  cwd: string,
  run: Runner = spawnRunner(cwd),
): Promise<IssueSeed | undefined> {
  const ref = issueRefOf(args);
  if (!ref) return undefined;
  await ensureGh(run);
  const issue = await fetchIssue(run, ref.number);
  return { issue, ref, task: issueTask(issue) };
}

/**
 * SPEC-0015 G1: depois de `hx run … --pr`, abre o PR rascunho com o report do run (título e
 * corpo do `pr-writer` quando há `writer`, ADR-0044 emenda 2026-10-21). Devolve o código de
 * saída: 0 com o PR aberto, 1 recusado (portões, branch, sem commit, `gh`).
 */
export async function deliverAfterRun(
  report: RunReport,
  opts: { cwd: string; task: string; seed?: IssueSeed; run?: Runner; writer?: PrWriter },
): Promise<number> {
  try {
    const pr = await openDraftPr({
      run: opts.run ?? spawnRunner(opts.cwd),
      report,
      task: opts.task,
      ...(opts.seed ? { issue: opts.seed.ref, issueTitle: opts.seed.issue.title } : {}),
      ...(opts.writer ? { writer: opts.writer } : {}),
    });
    const note = pr.writerError ? ` [texto do report: pr-writer falhou: ${pr.writerError}]` : "";
    console.log(
      `PR rascunho aberto: ${pr.url} (${pr.branch} → ${pr.base}, ${pr.commits} commit(s))${note}`,
    );
    return 0;
  } catch (e) {
    return reportError(e);
  }
}

/**
 * SPEC-0015 G2: `hx pr <runId> [--base <b>] [--issue <n> [--close]]` — PR de um run concluído,
 * lido do report.json. Revalida os portões no estado atual antes de empurrar.
 */
export async function prCommand(
  args: string[],
  cfg: Config,
  deps: { run?: Runner; gates?: () => Promise<{ passed: boolean; summary: string }> } = {},
): Promise<number> {
  const runId = args.find(
    (a, i) => !a.startsWith("--") && !["--base", "--issue"].includes(args[i - 1] ?? ""),
  );
  if (!runId) {
    console.error("uso: hx pr <runId> [--base <branch>] [--issue <n> [--close]]");
    return 2;
  }
  const run = deps.run ?? spawnRunner(cfg.projectRoot);
  try {
    const report = loadRunReport(cfg.runsDir, runId);
    const ref = issueRefOf(args);
    const base = flagValue(args, "--base");
    const gates =
      deps.gates ??
      (async () => {
        const rep = await runGates(cfg.gates, cfg.projectRoot, {
          stopOnFirstFailure: true,
          ops: buildOperations(cfg.projectRoot, cfg.operations),
        });
        return { passed: rep.passed, summary: rep.summary() };
      });
    const pr = await openDraftPr({
      run,
      report,
      gates,
      ...(ref ? { issue: ref } : {}),
      ...(base ? { base } : {}),
    });
    console.log(
      `PR rascunho aberto: ${pr.url} (${pr.branch} → ${pr.base}, ${pr.commits} commit(s))`,
    );
    return 0;
  } catch (e) {
    return reportError(e);
  }
}

/**
 * SPEC-0015 G4: `hx fix-ci --pr <n> | --branch <b> [--max-attempts N]`. O `implement` roda o
 * workflow de mesmo nome (o `cli.ts` o constrói com o Orchestrator; os testes injetam um falso).
 */
export async function fixCiCommand(
  args: string[],
  cfg: Config,
  deps: {
    implement: (task: string, attempt: number) => Promise<{ outcome: string; runId?: string }>;
    run?: Runner;
    sleep?: (ms: number) => Promise<void>;
  },
): Promise<number> {
  const prRaw = flagValue(args, "--pr");
  const branch = flagValue(args, "--branch");
  const maxRaw = flagValue(args, "--max-attempts");
  const maxAttempts = maxRaw === undefined ? 2 : Number(maxRaw);
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    console.error(`hx: --max-attempts espera um inteiro ≥ 1 (recebido: ${maxRaw})`);
    return 2;
  }
  const pr = prRaw === undefined ? undefined : Number(prRaw);
  if ((pr !== undefined && (!Number.isInteger(pr) || pr <= 0)) || (pr === undefined && !branch)) {
    console.error("uso: hx fix-ci --pr <n> | --branch <b> [--max-attempts N]");
    return 2;
  }
  try {
    const res = await fixCi({
      run: deps.run ?? spawnRunner(cfg.projectRoot),
      maxAttempts,
      implement: deps.implement,
      log: (line) => console.log(line),
      ...(pr !== undefined ? { pr } : {}),
      ...(branch ? { branch } : {}),
      ...(deps.sleep ? { sleep: deps.sleep } : {}),
    });
    const line = `fix-ci: ${res.status} (${res.attempts} tentativa(s)) — ${res.message}`;
    if (res.status === "fixed" || res.status === "nothing_to_fix") {
      console.log(line);
      return 0;
    }
    console.error(`hx: ${line}`);
    return 1;
  } catch (e) {
    return reportError(e);
  }
}
