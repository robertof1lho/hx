// decisão: ADR-0044
// Integração determinística de um run aprovado: o hx (código, nunca um modelo) leva o trabalho
// do run ao `target` com merge `--no-ff` num worktree isolado, roda os portões completos no
// resultado, empurra o `target` (sem force) e limpa o worktree e a branch do run. O piso dos
// agentes não muda: nenhum agente empurra para `main`; quem empurra é este módulo, só depois de
// portões verdes e revisão aprovada (C11, C13, C14). Qualquer falha antes do push deixa o remoto
// intocado; conflito de merge aborta e é relatado (resolução por agente é gatilho registrado).
// Emenda 2026-10-21: `[integrate] delivery = "pr"` troca merge+push do alvo por push da branch do
// run e um PR para o alvo; o `pr-writer` escreve o título/corpo do PR e o corpo do merge.
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import type { Config } from "../config/index.ts";
import { openDraftPr } from "../github/deliver.ts";
import { GithubError } from "../github/gh.ts";
import { type PrWriter, gatherPrFacts, writeOrFallback } from "../github/pr-text.ts";
import { type IssueRef, type RunReport, reportSummary } from "../github/report.ts";
import { type Runner, spawnRunner } from "../github/runner.ts";
import { EventLog } from "../kernel/events.ts";
import { buildOperations } from "../operations/factory.ts";
import {
  type CleanResult,
  cleanMergedWorktrees,
  deleteMergedBranch,
  liveRunIn,
} from "../operations/worktree-clean.ts";
import {
  type GitResult,
  addDetachedWorktree,
  copyNodeModules,
  git,
} from "../operations/worktree.ts";
import { agenticTools, resolveGitIdentity } from "../tools/agentic.ts";
import { noGates, runGates } from "../validation/gates.ts";
import { envSetupFor } from "../validation/setup.ts";

/** Estado do repositório do run no início dele (antes de qualquer edição do agente). */
export interface RunBaseline {
  /** Raiz do worktree onde o run trabalha; ausente fora de um repositório git. */
  root?: string;
  /** Branch atual; ausente com HEAD destacado. */
  branch?: string;
  head?: string;
  /** Working tree sem mudança (fora `.ai/runs`): tudo o que aparecer depois é do run. */
  clean: boolean;
  /** O run trabalha no checkout principal (não num worktree ligado). */
  mainCheckout: boolean;
}

const RUN_TRACES = ":(exclude).ai/runs";

/** Fotografia do repositório na partida do run (só leitura; nunca lança). */
export async function runBaseline(projectRoot: string): Promise<RunBaseline> {
  try {
    const top = await git(projectRoot, ["rev-parse", "--show-toplevel"]);
    if (top.code !== 0) return { clean: false, mainCheckout: false };
    const root = top.stdout.trim();
    const branch = await git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
    const head = await git(root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
    const status = await git(root, ["status", "--porcelain", "--", ".", RUN_TRACES]);
    const dirs = await git(root, [
      "rev-parse",
      "--path-format=absolute",
      "--git-dir",
      "--git-common-dir",
    ]);
    const [gitDir, common] = dirs.stdout.trim().split("\n");
    return {
      root,
      ...(branch.code === 0 ? { branch: branch.stdout.trim() } : {}),
      ...(head.code === 0 ? { head: head.stdout.trim() } : {}),
      clean: status.code === 0 && status.stdout.trim() === "",
      // No checkout principal o git-dir É o comum; num worktree ligado, `.git/worktrees/<nome>`.
      mainCheckout: dirs.code === 0 && gitDir !== undefined && gitDir === common,
    };
  } catch {
    return { clean: false, mainCheckout: false };
  }
}

/** O que a integração lê do report do run (subconjunto comum ao workflow e ao `--agentic`). */
export interface IntegrationReport {
  runId: string;
  outcome: string;
  runDir: string;
  validation?: string | null;
  review?: { status: string };
  familyDegraded?: unknown[];
  reviewPanels?: unknown[];
  /** Presente só no `--agentic`. */
  managerIterations?: number;
  /** Critérios com evidência (o relatório final): vai ao `pr-writer` e ao corpo do PR. */
  finalMessage?: string;
}

/** Aviso da integração: revisão da família do implementador aceita por `family_guard = "model"`. */
export const SAME_FAMILY_ACCEPTED = "same_family_review_accepted";

type RefusalCfg = Pick<Config, "reviewEnabled" | "gates"> & Partial<Pick<Config, "familyGuard">>;

/** Juiz da família do implementador sem painel de outra família (ADR-0030/ADR-0043). */
function sameFamilyOnly(report: IntegrationReport): boolean {
  return Boolean(report.familyDegraded?.length) && !report.reviewPanels?.length;
}

export interface Refusal {
  reason:
    | "not_completed"
    | "gates_red"
    | "no_gates"
    | "review_disabled"
    | "review_not_approved"
    | "review_degraded"
    | "backend"
    | "not_git"
    | "detached_head"
    | "on_target"
    | "dirty_before_run";
  detail: string;
}

/**
 * Último veredito do juiz de conclusão (`completion_judge`) no events.jsonl do run. O veredito
 * original do juiz (`judgeVerdict`) vence o efetivo: um COMPLETE só por critério não verificável
 * no sandbox (D3) completa o run, mas não libera o merge automático sozinho.
 */
export function completionVerdict(runDir: string): string | undefined {
  const path = join(runDir, "events.jsonl");
  if (!existsSync(path)) return undefined;
  let verdict: string | undefined;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.includes('"completion_judge"')) continue;
    try {
      const rec = JSON.parse(line) as { kind?: string; verdict?: unknown; judgeVerdict?: unknown };
      if (rec.kind === "completion_judge" && typeof rec.verdict === "string")
        verdict = typeof rec.judgeVerdict === "string" ? rec.judgeVerdict : rec.verdict;
    } catch {
      // linha truncada
    }
  }
  return verdict;
}

/**
 * ADR-0044: as condições da integração, todas em código. Desfecho `completed`, nenhum portão
 * vermelho e pelo menos um portão configurado, revisão ligada e APROVADA (workflow: o revisor;
 * `--agentic`: o juiz de conclusão disse COMPLETE). Inconclusiva, sem veredito, pulada ou
 * desligada não aprova (ADR-0031); juiz da família do implementador sem painel também não
 * (ADR-0030/ADR-0043) quando degradado pelo `prefer`. Emenda 2026-10-21: com `family_guard =
 * "model"` (o operador aceitou revisão da mesma família) a aprovação vale, com o aviso
 * `same_family_review_accepted` (`integrationWarnings`). Devolve o motivo da recusa, ou undefined.
 */
export function integrationRefusal(
  report: IntegrationReport,
  cfg: RefusalCfg,
): Refusal | undefined {
  if (report.outcome !== "completed")
    return { reason: "not_completed", detail: `o run terminou em '${report.outcome}'` };
  if (report.validation?.includes("FALHOU"))
    return { reason: "gates_red", detail: `portão vermelho no run (${report.validation})` };
  if (noGates(cfg.gates))
    return { reason: "no_gates", detail: "nenhum portão em [validation]: nada prova o merge" };
  if (!cfg.reviewEnabled)
    return { reason: "review_disabled", detail: "revisão desligada neste run (--no-review)" };
  if (report.managerIterations !== undefined) {
    const verdict = completionVerdict(report.runDir);
    if (verdict === undefined)
      return {
        reason: "review_disabled",
        detail: "o juiz de conclusão não julgou este run ([agentic] completion_judge)",
      };
    if (verdict !== "COMPLETE")
      return { reason: "review_not_approved", detail: `juiz de conclusão: ${verdict}` };
  } else {
    const status = report.review?.status;
    if (status === "disabled" || status === "skipped" || status === undefined)
      return {
        reason: "review_disabled",
        detail: `revisão ${status ?? "ausente"}: sem aprovação dos juízes`,
      };
    if (status !== "approved")
      return { reason: "review_not_approved", detail: `revisão ${status}` };
  }
  if (sameFamilyOnly(report) && cfg.familyGuard !== "model")
    return {
      reason: "review_degraded",
      detail: "juiz da família do implementador, sem painel de outra família",
    };
  return undefined;
}

/** Avisos de uma integração permitida (vão ao `integrate_start` e ao `report.integration`). */
export function integrationWarnings(report: IntegrationReport, cfg: RefusalCfg): string[] {
  return sameFamilyOnly(report) && cfg.familyGuard === "model" ? [SAME_FAMILY_ACCEPTED] : [];
}

/** Recusas que dependem do repositório (não do report). */
function baselineRefusal(
  baseline: RunBaseline,
  cfg: Pick<Config, "operations" | "integrate">,
): Refusal | undefined {
  const backend = cfg.operations.backend;
  if (backend === "ssh" || backend === "container")
    return { reason: "backend", detail: `backend '${backend}': o trabalho não está no host` };
  if (!baseline.root || !baseline.head)
    return { reason: "not_git", detail: "fora de um repositório git com commits" };
  if (!baseline.branch)
    return {
      reason: "detached_head",
      detail: "HEAD destacado: o run não tem branch para integrar",
    };
  if (baseline.branch === cfg.integrate.target)
    return {
      reason: "on_target",
      detail: `o run trabalhou na própria '${baseline.branch}': rode-o numa branch dedicada`,
    };
  if (!baseline.clean)
    return {
      reason: "dirty_before_run",
      detail: "havia mudança não commitada antes do run: não dá para separar o trabalho do run",
    };
  return undefined;
}

export interface IntegrationCleanup {
  runWorktree: "removed" | "kept_main_checkout" | "failed";
  branch: "deleted" | "kept" | "failed";
  remoteBranch: "deleted" | "absent" | "kept" | "failed";
  /** Onde a pasta do run foi parar (no checkout principal), quando o worktree saiu. */
  archivedRunDir?: string;
  sweep?: Pick<CleanResult, "removed" | "skipped">;
  errors?: string[];
}

export interface IntegrationResult {
  /** `pr_opened`: `delivery = "pr"` empurrou a branch do run e abriu o PR. */
  status: "integrated" | "pr_opened" | "refused" | "integration_conflict" | "failed";
  delivery: "push" | "pr";
  reason?: string;
  detail?: string;
  target: string;
  remote: string;
  branch?: string;
  /** Commits do run commitados agora pela integração (trabalho que o workflow deixou pendente). */
  committed?: string;
  mergeCommit?: string;
  gates?: string;
  conflicts?: string[];
  pushed: boolean;
  cleanup?: IntegrationCleanup;
  /** `delivery = "pr"`: o PR aberto. */
  pr?: { url: string; draft: boolean; base: string };
  /** De onde saiu o texto do PR / do corpo do merge (`fallback` = o report, sem escritor). */
  text?: "writer" | "fallback";
  writerError?: string;
  /** Ex.: `same_family_review_accepted`. */
  warnings?: string[];
}

export interface IntegrateDeps {
  /** Commit do trabalho pendente; padrão: a ferramenta `commit` (portões antes, sempre). */
  commit?: (message: string) => Promise<string>;
  /** Portões no worktree do merge; padrão: `runGates` com o backend do projeto nele. */
  gates?: (cwd: string) => Promise<{ passed: boolean; summary: string }>;
  /** Há run vivo neste worktree (varredura)? Padrão: `liveRunIn`. */
  inUse?: (path: string) => boolean;
  /** `pr-writer`: título/corpo do PR e do merge; ausente ou falho, o texto do report. */
  writer?: PrWriter;
  /** Executor de `git`/`gh` da entrega por PR e dos fatos do escritor; padrão: `spawnRunner`. */
  run?: Runner;
}

export interface IntegrateArgs {
  cfg: Config;
  report: IntegrationReport;
  baseline: RunBaseline;
  log: EventLog;
  task?: string;
  /** Issue do run (`hx run --issue`): `Closes`/`Refs #n` no PR. */
  issue?: IssueRef;
  deps?: IntegrateDeps;
}

/** Primeira linha útil da tarefa, para a mensagem do commit e do merge. */
function subject(task: string | undefined, runId: string): string {
  const line = (task ?? "")
    .split("\n")
    .map((l) => l.replace(/^#+\s*/, "").trim())
    .find((l) => l !== "" && !/^(objetivo|goal)$/i.test(l));
  return (line ?? `hx run ${runId}`).slice(0, 72);
}

function firstErr(r: GitResult): string {
  return (r.stderr.trim() || r.stdout.trim()).split("\n").slice(-3).join(" ").slice(0, 300);
}

/** Pasta onde os hooks do repositório não estão: o merge da integração roda sem eles. */
function noHooksDir(scratch: string): string {
  const dir = join(scratch, "no-hooks");
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Grava a chave `integration` no report.json do run. */
function writeIntegrationReport(runDir: string, result: IntegrationResult): void {
  const path = join(runDir, "report.json");
  if (!existsSync(path)) return;
  try {
    const report = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    report.integration = result;
    writeFileSync(path, JSON.stringify(report, null, 2), "utf8");
  } catch {
    // report ilegível: o evento fica como registro
  }
}

/**
 * ADR-0044: integra o run aprovado no `target`. Ordem: condições (report e repositório) → commit
 * do que o run deixou pendente → fetch do alvo → merge `--no-ff` num worktree destacado →
 * portões completos no resultado → push do alvo (sem force) → limpeza. Toda etapa emite seu
 * evento e o resultado vai para `report.integration`. Nunca lança.
 */
export async function integrateRun(args: IntegrateArgs): Promise<IntegrationResult> {
  const { cfg, report, baseline, log } = args;
  const { target, remote, delivery } = cfg.integrate;
  const base: IntegrationResult = {
    status: "refused",
    delivery,
    target,
    remote,
    pushed: false,
    ...(baseline.branch ? { branch: baseline.branch } : {}),
  };
  let runDir = report.runDir;
  const finish = (result: IntegrationResult): IntegrationResult => {
    writeIntegrationReport(runDir, result);
    return result;
  };
  const refused = integrationRefusal(report, cfg) ?? baselineRefusal(baseline, cfg);
  if (refused) {
    log.emit("integrate_failed", { stage: "preconditions", ...refused });
    return finish({ ...base, reason: refused.reason, detail: refused.detail });
  }
  // baselineRefusal garantiu root, head e branch.
  const root = baseline.root as string;
  const branch = baseline.branch as string;
  const fail = (
    stage: string,
    reason: string,
    detail: string,
    extra: Partial<IntegrationResult> = {},
  ) => {
    log.emit("integrate_failed", { stage, reason, detail });
    return finish({ ...base, ...extra, status: "failed", reason, detail });
  };
  const warnings = integrationWarnings(report, cfg);
  if (warnings.length) base.warnings = warnings;
  log.emit("integrate_start", {
    branch,
    target,
    remote,
    delivery,
    runId: report.runId,
    ...(warnings.length ? { warnings } : {}),
  });
  const runner = args.deps?.run ?? spawnRunner(root);

  // 1. O trabalho do run commitado na branch dele (o `implement` deixa as mudanças pendentes).
  const result: IntegrationResult = { ...base, status: "failed" };
  try {
    const pending = await git(root, ["status", "--porcelain", "--", ".", RUN_TRACES]);
    if (pending.code !== 0) return fail("commit", "git_status", firstErr(pending));
    if (pending.stdout.trim() !== "") {
      const commit = args.deps?.commit ?? defaultCommit(cfg, log);
      const out = await commit(`${subject(args.task, report.runId)} (hx run ${report.runId})`);
      if (!out.startsWith("ok:")) return fail("commit", "commit_refused", out.slice(0, 300));
      result.committed = (await git(root, ["rev-parse", "HEAD"])).stdout.trim();
      const after = await git(root, ["status", "--porcelain", "--", ".", RUN_TRACES]);
      if (after.stdout.trim() !== "")
        return fail("commit", "dirty_after_commit", "o working tree segue sujo depois do commit");
    }
    const tip = (await git(root, ["rev-parse", `refs/heads/${branch}`])).stdout.trim();
    if (delivery === "pr") return finish(await deliverByPr(args, root, runner, result));

    // 2. O alvo como está no remoto agora.
    const fetch = await git(root, ["fetch", "--quiet", remote, target]);
    if (fetch.code !== 0) return fail("fetch", "fetch_failed", firstErr(fetch), result);
    const targetRef = `refs/remotes/${remote}/${target}`;
    const fetched = await git(root, ["rev-parse", "--verify", "--quiet", "FETCH_HEAD^{commit}"]);
    if (fetched.code !== 0) return fail("fetch", "fetch_failed", "FETCH_HEAD ausente", result);
    const targetSha = fetched.stdout.trim();
    const ahead = await git(root, ["rev-list", "--count", `${targetSha}..${tip}`]);
    if (Number(ahead.stdout.trim()) <= 0)
      return fail(
        "fetch",
        "nothing_to_integrate",
        `'${branch}' não tem commit à frente de ${remote}/${target}`,
        result,
      );

    // 3. Merge `--no-ff` num worktree destacado no alvo (o checkout do operador fica intacto).
    const wt = await addDetachedWorktree(root, `integrate-${report.runId}`, targetSha);
    try {
      const identity = resolveGitIdentity(root, cfg.git);
      const env = {
        GIT_AUTHOR_NAME: identity.name,
        GIT_AUTHOR_EMAIL: identity.email,
        GIT_COMMITTER_NAME: identity.name,
        GIT_COMMITTER_EMAIL: identity.email,
      };
      // O corpo do merge vem do `pr-writer`; sem ele, só o assunto (como antes da emenda).
      const written = await writeOrFallback(
        args.deps?.writer,
        {
          mode: "merge",
          ...(args.task ? { task: args.task } : {}),
          report: reportSummary(report),
          ...(await gatherPrFacts(runner, targetSha, tip)),
          ...(args.issue ? { issue: args.issue } : {}),
        },
        { title: "", body: "" },
      );
      result.text = written.source;
      if (args.deps?.writer && written.error) result.writerError = written.error;
      const subjectLine = `Merge branch '${branch}' (hx run ${report.runId})`;
      const message =
        written.source === "writer"
          ? `${subjectLine}\n\n${written.text.title}\n\n${written.text.body}`
          : subjectLine;
      const merge = await git(
        wt.path,
        [
          "-c",
          `core.hooksPath=${noHooksDir(wt.scratch)}`,
          "merge",
          "--no-ff",
          "--no-edit",
          "-m",
          message,
          tip,
        ],
        undefined,
        env,
      );
      if (merge.code !== 0) {
        const unmerged = await git(wt.path, ["diff", "--name-only", "--diff-filter=U"]);
        const conflicts = unmerged.stdout.split("\n").filter(Boolean);
        await git(wt.path, ["merge", "--abort"]);
        const detail = conflicts.length ? `conflito em ${conflicts.join(", ")}` : firstErr(merge);
        log.emit("integrate_conflict", { branch, target, conflicts, detail });
        return finish({
          ...result,
          status: "integration_conflict",
          reason: "integration_conflict",
          detail,
          conflicts,
        });
      }
      const mergeSha = (await git(wt.path, ["rev-parse", "HEAD"])).stdout.trim();
      result.mergeCommit = mergeSha;
      log.emit("integrate_merged", { branch, target, mergeCommit: mergeSha, base: targetSha });

      // 4. Portões completos no resultado do merge.
      await copyNodeModules(root, join(wt.path, "node_modules"), { onNotice: () => {} });
      const gates = args.deps?.gates ?? defaultGates(cfg, log);
      const g = await gates(wt.path);
      result.gates = g.summary;
      log.emit("integrate_gates", { passed: g.passed, summary: g.summary });
      if (!g.passed) return fail("gates", "gates_red_after_merge", g.summary, result);

      // 5. Push do alvo: só ele, nunca force. Remoto que andou desde o fetch recusa (não-ff).
      const push = await git(wt.path, [
        "push",
        "--quiet",
        remote,
        `${mergeSha}:refs/heads/${target}`,
      ]);
      if (push.code !== 0) return fail("push", "push_rejected", firstErr(push), result);
      result.pushed = true;
      await git(root, ["update-ref", targetRef, mergeSha]);
      log.emit("integrate_pushed", { remote, target, mergeCommit: mergeSha });
    } finally {
      await wt.remove();
    }

    // 6. Limpeza: worktree e branch do run, branch remota integrada e a varredura.
    result.status = "integrated";
    if (cfg.integrate.cleanup) {
      const cleaned = await cleanupAfterIntegration({
        root,
        branch,
        tip,
        mergeSha: result.mergeCommit as string,
        baseline,
        cfg,
        runDir,
        inUse: args.deps?.inUse ?? liveRunIn,
      });
      result.cleanup = cleaned.cleanup;
      runDir = cleaned.runDir;
      // A pasta do run pode ter mudado (arquivada no checkout principal): o evento vai para lá.
      const sink = runDir === report.runDir ? log : new EventLog(runDir);
      sink.emit("integrate_cleanup", { ...cleaned.cleanup });
    }
    return finish(result);
  } catch (e) {
    return fail("exception", "exception", e instanceof Error ? e.message : String(e), result);
  }
}

/**
 * `delivery = "pr"`: fetch do alvo (atualiza `<remote>/<target>`), push da branch do run e PR
 * para o alvo pelo `gh` (`openDraftPr`, rascunho só com `draft = true`). O alvo não recebe
 * nada do hx; worktree e branch do run ficam até o PR ser mesclado (a varredura de
 * `hx worktrees clean` os remove depois).
 */
async function deliverByPr(
  args: IntegrateArgs,
  root: string,
  run: Runner,
  result: IntegrationResult,
): Promise<IntegrationResult> {
  const { cfg, report, log } = args;
  const { target, remote, draft } = cfg.integrate;
  const failed = (stage: string, reason: string, detail: string): IntegrationResult => {
    log.emit("integrate_failed", { stage, reason, detail });
    return { ...result, status: "failed", reason, detail };
  };
  const fetch = await git(root, ["fetch", "--quiet", remote, target]);
  if (fetch.code !== 0) return failed("fetch", "fetch_failed", firstErr(fetch));
  try {
    const pr = await openDraftPr({
      run,
      report: report as RunReport,
      base: target,
      remote,
      draft,
      ...(args.task ? { task: args.task } : {}),
      ...(args.issue ? { issue: args.issue } : {}),
      ...(args.deps?.writer ? { writer: args.deps.writer } : {}),
    });
    const out: IntegrationResult = {
      ...result,
      status: "pr_opened",
      pushed: true,
      pr: { url: pr.url, draft: pr.draft, base: pr.base },
      text: pr.text,
      ...(pr.writerError ? { writerError: pr.writerError } : {}),
    };
    log.emit("integrate_pr_opened", {
      url: pr.url,
      branch: pr.branch,
      base: pr.base,
      draft: pr.draft,
      text: pr.text,
      ...(pr.writerError ? { writerError: pr.writerError } : {}),
    });
    return out;
  } catch (e) {
    if (e instanceof GithubError) return failed("pr", "pr_failed", e.message.slice(0, 300));
    throw e;
  }
}

function defaultCommit(cfg: Config, log: EventLog): (message: string) => Promise<string> {
  const setup = envSetupFor(cfg, (kind, f) => log.emit(kind, f));
  const tool = agenticTools(cfg, log, setup ? { setup } : {}).find((t) => t.name === "commit");
  if (!tool) throw new Error("ferramenta commit ausente");
  return async (message) => String(await tool.fn({ message }));
}

function defaultGates(
  cfg: Config,
  log: EventLog,
): (cwd: string) => Promise<{ passed: boolean; summary: string }> {
  return async (cwd) => {
    const operations = { ...cfg.operations, root: "" };
    const setup = envSetupFor({ projectRoot: cwd, operations, setup: cfg.setup }, (kind, f) =>
      log.emit(kind, f),
    );
    const rep = await runGates(cfg.gates, cwd, {
      stopOnFirstFailure: false,
      ops: buildOperations(cwd, operations),
      ...(setup ? { setup } : {}),
    });
    return { passed: rep.passed, summary: rep.summary() };
  };
}

/** Caminho do checkout principal do repositório (o primeiro de `git worktree list`). */
async function mainCheckoutOf(root: string): Promise<string> {
  const r = await git(root, ["worktree", "list", "--porcelain"]);
  const first = r.stdout.split("\n").find((l) => l.startsWith("worktree "));
  return first ? first.slice("worktree ".length) : root;
}

/**
 * Copia as pastas de run de `<worktree>/.ai/runs` para o checkout principal (as que ainda não
 * existem lá): os traces sobrevivem à remoção do worktree. Devolve as copiadas.
 */
function archiveRuns(worktree: string, main: string): string[] {
  const from = join(worktree, ".ai", "runs");
  const to = join(main, ".ai", "runs");
  let ids: string[] = [];
  try {
    ids = readdirSync(from);
  } catch {
    return [];
  }
  const copied: string[] = [];
  for (const id of ids) {
    const dest = join(to, id);
    if (existsSync(dest)) continue;
    mkdirSync(to, { recursive: true });
    cpSync(join(from, id), dest, { recursive: true });
    copied.push(dest);
  }
  return copied;
}

async function cleanupAfterIntegration(a: {
  root: string;
  branch: string;
  tip: string;
  mergeSha: string;
  baseline: RunBaseline;
  cfg: Config;
  runDir: string;
  inUse: (path: string) => boolean;
}): Promise<{ cleanup: IntegrationCleanup; runDir: string }> {
  const { remote, target } = a.cfg.integrate;
  const errors: string[] = [];
  const cleanup: IntegrationCleanup = {
    runWorktree: "kept_main_checkout",
    branch: "kept",
    remoteBranch: "absent",
  };
  let runDir = a.runDir;
  const main = await mainCheckoutOf(a.root);

  // Branch remota do run (ex.: a do `--pr`): só sai se a ponta dela já está no merge empurrado.
  const ls = await git(a.root, ["ls-remote", "--heads", remote, `refs/heads/${a.branch}`]);
  const remoteTip = ls.code === 0 ? ls.stdout.trim().split(/\s+/)[0] : undefined;
  if (ls.code !== 0) {
    cleanup.remoteBranch = "failed";
    errors.push(`ls-remote: ${firstErr(ls)}`);
  } else if (remoteTip) {
    const contained = await git(a.root, ["merge-base", "--is-ancestor", remoteTip, a.mergeSha]);
    if (contained.code !== 0) cleanup.remoteBranch = "kept";
    else {
      const del = await git(a.root, [
        "push",
        "--quiet",
        remote,
        "--delete",
        `refs/heads/${a.branch}`,
      ]);
      cleanup.remoteBranch = del.code === 0 ? "deleted" : "failed";
      if (del.code !== 0) errors.push(`push --delete: ${firstErr(del)}`);
    }
  }

  // Worktree do run: só um worktree ligado (o checkout principal nunca sai). Sem `--force`.
  if (!a.baseline.mainCheckout) {
    const archived = archiveRuns(a.root, main);
    const rm = await git(main, ["worktree", "remove", a.root]);
    if (rm.code !== 0) {
      for (const dir of archived) rmSync(dir, { recursive: true, force: true });
      cleanup.runWorktree = "failed";
      errors.push(`worktree remove: ${firstErr(rm)}`);
    } else {
      cleanup.runWorktree = "removed";
      const moved = join(main, ".ai", "runs", basename(a.runDir));
      if (existsSync(moved)) {
        runDir = moved;
        cleanup.archivedRunDir = moved;
      }
      const sink = { branchErrors: [] as { branch: string; detail: string }[] };
      const ok = await deleteMergedBranch(main, a.branch, a.tip, sink);
      cleanup.branch = ok ? "deleted" : "failed";
      for (const e of sink.branchErrors) errors.push(`branch ${e.branch}: ${e.detail}`);
    }
  }

  // Varredura: outros worktrees já integrados no alvo.
  try {
    const sweep = await cleanMergedWorktrees(main, {
      target,
      targetRef: a.mergeSha,
      inUse: a.inUse,
    });
    cleanup.sweep = { removed: sweep.removed, skipped: sweep.skipped };
    for (const e of sweep.branchErrors) errors.push(`branch ${e.branch}: ${e.detail}`);
  } catch (e) {
    errors.push(`varredura: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (errors.length) cleanup.errors = errors;
  return { cleanup, runDir };
}
