// decisão: ADR-0044
// `hx worktrees clean [--dry-run]`: remove os worktrees cuja branch já entrou no alvo de
// `[integrate]` (`target`, medido em `<remote>/<target>` ou, sem ele, na branch local), limpos,
// sem trava, fora do checkout principal e sem run vivo, arquivando antes os `.ai/runs/*` deles no
// checkout principal; lista os que ficaram e por quê. Sem `--dry-run`, também tira os `wt-*`
// órfãos de runs mortos. Não busca o remoto (só refs locais).
import type { Config } from "../config/index.ts";
import { cleanMergedWorktrees } from "../operations/worktree-clean.ts";
import { git, sweepOrphanWorktrees } from "../operations/worktree.ts";

const USAGE = "uso: hx worktrees clean [--dry-run]";

/** Motivos em pt-BR simples (saída para humano). */
const REASONS: Record<string, string> = {
  main_checkout: "checkout principal",
  bare: "repositório bare",
  detached: "HEAD destacado",
  locked: "travado (git worktree lock)",
  missing: "pasta ausente (git worktree prune)",
  target_branch: "é a branch alvo",
  unmerged: "branch não integrada no alvo",
  dirty: "mudanças não commitadas",
  in_use: "run do hx em andamento",
  archive_failed: "cópia dos runs para o checkout principal falhou",
  remove_failed: "git worktree remove recusou",
};

/** A ref do alvo: `<remote>/<target>` se existir, senão a branch local; undefined sem nenhuma. */
async function targetRef(
  root: string,
  cfg: Pick<Config, "integrate">,
): Promise<string | undefined> {
  const { remote, target } = cfg.integrate;
  for (const ref of [`refs/remotes/${remote}/${target}`, `refs/heads/${target}`]) {
    const r = await git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
    if (r.code === 0) return ref;
  }
  return undefined;
}

export async function worktreesCommand(
  args: string[],
  cfg: Pick<Config, "projectRoot" | "integrate">,
  deps: { inUse?: (path: string) => boolean; log?: (line: string) => void } = {},
): Promise<number> {
  const out = deps.log ?? ((line: string) => console.log(line));
  const [sub, ...flags] = args;
  const unknown = flags.filter((f) => f !== "--dry-run");
  if (sub !== "clean" || unknown.length) {
    console.error(USAGE);
    return 2;
  }
  const dryRun = flags.includes("--dry-run");
  const root = cfg.projectRoot;
  const ref = await targetRef(root, cfg);
  if (!ref) {
    console.error(
      `hx: alvo '${cfg.integrate.target}' não encontrado (nem ${cfg.integrate.remote}/${cfg.integrate.target}); ajuste [integrate] target/remote`,
    );
    return 1;
  }
  let result: Awaited<ReturnType<typeof cleanMergedWorktrees>>;
  try {
    result = await cleanMergedWorktrees(root, {
      target: cfg.integrate.target,
      targetRef: ref,
      dryRun,
      ...(deps.inUse ? { inUse: deps.inUse } : {}),
    });
  } catch (e) {
    console.error(`hx: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
  const orphans = dryRun ? [] : (await sweepOrphanWorktrees(root)).removed;
  const head = dryRun ? "seriam removidos (--dry-run)" : "removidos";
  out(`alvo: ${ref}`);
  if (result.removed.length) {
    out(`${head}:`);
    for (const r of result.removed) out(`  ${r.path} (${r.branch})`);
  } else out(dryRun ? "nada seria removido" : "nada removido");
  for (const o of orphans) out(`  ${o} (wt-* órfão)`);
  if (result.archived.length) {
    out(
      dryRun
        ? "runs que seriam arquivados no checkout principal:"
        : "runs arquivados no checkout principal:",
    );
    for (const a of result.archived) {
      const kept = a.existing.length ? `; já existiam, mantidos: ${a.existing.join(", ")}` : "";
      out(`  ${a.path}: ${a.runs.join(", ") || "nenhum novo"}${kept}`);
    }
  }
  if (result.skipped.length) {
    out("mantidos:");
    for (const s of result.skipped) {
      const why = REASONS[s.reason] ?? s.reason;
      out(
        `  ${s.path}${s.branch ? ` (${s.branch})` : ""}: ${why}${s.detail ? ` — ${s.detail}` : ""}`,
      );
    }
  }
  for (const e of result.branchErrors) out(`branch ${e.branch} não apagada: ${e.detail}`);
  return result.branchErrors.length ? 1 : 0;
}
