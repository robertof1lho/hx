// SPEC-0015 D2/G1/G2: empurra a branch do run e abre PR rascunho com o relatório no corpo.
// Toda recusa acontece ANTES de qualquer operação que toque o remoto (push, `gh pr create`).
import { GithubError, ensureGh, firstLine, must } from "./gh.ts";
import {
  type IssueRef,
  type RunReport,
  prBody,
  prTitle,
  refusalFromReport,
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
}

export interface Delivered {
  url: string;
  branch: string;
  base: string;
  commits: number;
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
 * SPEC-0015 G1: abre o PR rascunho. Ordem: `gh` autenticado → portões verdes no report →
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

  // Daqui em diante toca o remoto. O destino é sempre `refs/heads/<branch>` (≠ main/master).
  await must(run, ["git", "push", "--set-upstream", remote, `HEAD:refs/heads/${branch}`]);
  const task = opts.task ?? runTask(report.runDir);
  const body = prBody(report, {
    ...(task ? { task } : {}),
    ...(opts.issue ? { issue: opts.issue } : {}),
  });
  const title = prTitle(report, {
    ...(task ? { task } : {}),
    ...(opts.issueTitle ? { issueTitle: opts.issueTitle } : {}),
  });
  const created = await must(
    run,
    [
      "gh",
      "pr",
      "create",
      "--draft",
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
  return { url, branch, base: base.name, commits };
}
