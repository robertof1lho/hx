// SPEC-0015 D2/G1/G2: empurra a branch do run e abre PR (rascunho por padrão) com o relatório.
// Toda recusa acontece ANTES de qualquer operação que toque o remoto (push, `gh pr create`).
// ADR-0044 (emenda 2026-10-21): título e corpo vêm do `pr-writer` quando há escritor; falha
// dele cai no texto do report.
import { GithubError, ensureGh, firstLine, must } from "./gh.ts";
import { type PrWriter, type WrittenText, gatherPrFacts, writeOrFallback } from "./pr-text.ts";
import {
  type IssueRef,
  type RunReport,
  prBody,
  prTitle,
  refusalFromReport,
  reportSummary,
  runTask,
} from "./report.ts";
import type { Runner } from "./runner.ts";

/** Branches que nunca recebem push do hx (SPEC-0015 D2). */
const PROTECTED = new Set(["main", "master"]);

export interface DeliverOptions {
  run: Runner;
  report: RunReport;
  /** Tarefa do run; ausente, é lida do events.jsonl do run. */
  task?: string;
  issue?: IssueRef;
  issueTitle?: string;
  /** Branch base do PR; ausente, a primeira de `<remote>/main`, `<remote>/master`, `main`, `master`. */
  base?: string;
  remote?: string;
  /** Revalidação opcional dos portões no estado atual (o `hx pr` a usa: o run pode ser antigo). */
  gates?: () => Promise<{ passed: boolean; summary: string }>;
  /** PR rascunho (padrão true: `hx run --pr`, `hx pr`); `[integrate] draft` decide no `pr`. */
  draft?: boolean;
  /** `pr-writer`: título e corpo; ausente ou falho, o texto do report. */
  writer?: PrWriter;
}

export interface Delivered {
  url: string;
  branch: string;
  base: string;
  commits: number;
  draft: boolean;
  /** De onde saíram título e corpo. */
  text: "writer" | "fallback";
  /** Por que o escritor não serviu. */
  writerError?: string;
}

/** Tenta cada candidata a base; devolve a ref que existe e o nome da branch base. */
async function resolveBase(
  run: Runner,
  remote: string,
  base: string | undefined,
): Promise<{ ref: string; name: string }> {
  const names = base ? [base] : ["main", "master"];
  for (const name of names) {
    for (const ref of [`refs/remotes/${remote}/${name}`, `refs/heads/${name}`]) {
      const r = await run(["git", "rev-parse", "--verify", "--quiet", ref]);
      if (r.code === 0) return { ref, name };
    }
  }
  throw new GithubError(
    `branch base não encontrada (${names.join(", ")}): passe --base <branch> a \`hx pr\``,
  );
}

/**
 * SPEC-0015 G1: abre o PR (rascunho salvo `draft: false`). Ordem: `gh` autenticado → portões verdes no report →
 * branch dedicada (não `main`/`master`, não HEAD destacado) → há commit à frente da base →
 * portões revalidados (se pedido) → push da branch → `gh pr create --draft`.
 */
export async function openDraftPr(opts: DeliverOptions): Promise<Delivered> {
  const { run, report } = opts;
  const remote = opts.remote ?? "origin";
  await ensureGh(run);
  const refused = refusalFromReport(report);
  if (refused) throw new GithubError(refused);

  const head = await must(run, ["git", "rev-parse", "--abbrev-ref", "HEAD"]);
  const branch = head.stdout.trim();
  if (branch === "HEAD" || branch === "") {
    throw new GithubError("HEAD destacado: faça checkout da branch do run antes do PR");
  }
  if (PROTECTED.has(branch)) {
    throw new GithubError(
      `HEAD está em '${branch}': o hx nunca empurra para main/master; rode numa branch dedicada`,
    );
  }
  const base = await resolveBase(run, remote, opts.base);
  if (base.name === branch) {
    throw new GithubError(`a branch '${branch}' é a própria base do PR: nada a entregar`);
  }
  const count = await must(run, ["git", "rev-list", "--count", `${base.ref}..HEAD`]);
  const commits = Number(count.stdout.trim());
  if (!Number.isFinite(commits) || commits <= 0) {
    throw new GithubError(
      `nenhum commit em '${branch}' à frente de '${base.name}': nada a entregar`,
    );
  }
  if (opts.gates) {
    const g = await opts.gates();
    if (!g.passed) throw new GithubError(`portões vermelhos agora (${g.summary}): PR recusado`);
  }

  const draft = opts.draft !== false;
  const task = opts.task ?? runTask(report.runDir);
  const fallback = {
    title: prTitle(report, {
      ...(task ? { task } : {}),
      ...(opts.issueTitle ? { issueTitle: opts.issueTitle } : {}),
    }),
    body: prBody(report, {
      ...(task ? { task } : {}),
      ...(opts.issue ? { issue: opts.issue } : {}),
      draft,
    }),
  };
  const written: WrittenText = opts.writer
    ? await writeOrFallback(
        opts.writer,
        {
          mode: "pr",
          ...(task ? { task } : {}),
          report: reportSummary(report),
          ...(await gatherPrFacts(run, base.ref, "HEAD")),
          ...(opts.issue ? { issue: opts.issue } : {}),
        },
        fallback,
      )
    : { text: fallback, source: "fallback" };
  const { title, body } = written.text;

  // Daqui em diante toca o remoto. O destino é sempre `refs/heads/<branch>` (≠ main/master).
  await must(run, ["git", "push", "--set-upstream", remote, `HEAD:refs/heads/${branch}`]);
  const created = await must(
    run,
    [
      "gh",
      "pr",
      "create",
      ...(draft ? ["--draft"] : []),
      "--base",
      base.name,
      "--head",
      branch,
      "--title",
      title,
      "--body-file",
      "-",
    ],
    { stdin: body },
  );
  const url = firstLine(created.stdout.split("\n").reverse().join("\n"));
  return {
    url,
    branch,
    base: base.name,
    commits,
    draft,
    text: written.source,
    ...(opts.writer && written.error ? { writerError: written.error } : {}),
  };
}
