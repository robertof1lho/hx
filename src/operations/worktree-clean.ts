// decisão: ADR-0044
// Varredura dos worktrees já integrados (`hx worktrees clean`, e depois de cada integração). Só
// sai um worktree com branch que entrou no alvo por merge, sem mudança pendente, sem trava, que
// não é o checkout principal nem está em uso por um run vivo do hx. Nunca `--force`: o
// `git worktree remove` comum recusa o que estiver sujo. Os destacados ficam com a limpeza dos
// `wt-*` órfãos (`sweepOrphanWorktrees`).
//
// Antes do `git worktree remove`, os runs do worktree (`.ai/runs/*`, fora do git) vão para o
// `.ai/runs/` do checkout principal: a auditoria de 2026-10-21 achou 92 runs sem nenhum trace
// porque a varredura apagava o worktree com eles dentro. Run que já existe no principal não é
// sobrescrito; cópia que falha mantém o worktree (`archive_failed`).
import { cpSync, existsSync, mkdirSync, readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { procStartOf, readProcessInfo } from "../kernel/pause.ts";
import { pidAlive } from "../kernel/resources.ts";
import { git } from "./worktree.ts";

export interface WorktreeEntry {
  path: string;
  /** Nome curto da branch (`refs/heads/` removido); ausente em HEAD destacado. */
  branch?: string;
  head?: string;
  bare: boolean;
  detached: boolean;
  locked: boolean;
  prunable: boolean;
  /** O primeiro da lista do git: o checkout principal do repositório. */
  main: boolean;
}

/** `git worktree list --porcelain` em entradas; o primeiro é o checkout principal. */
export async function listWorktrees(repoRoot: string): Promise<WorktreeEntry[]> {
  const r = await git(repoRoot, ["worktree", "list", "--porcelain"]);
  if (r.code !== 0) throw new Error(`git worktree list falhou: ${r.stderr.trim()}`);
  const out: WorktreeEntry[] = [];
  for (const block of r.stdout.split("\n\n")) {
    const lines = block.split("\n").filter((l) => l !== "");
    const first = lines[0];
    if (!first?.startsWith("worktree ")) continue;
    const entry: WorktreeEntry = {
      path: first.slice("worktree ".length),
      bare: false,
      detached: false,
      locked: false,
      prunable: false,
      main: out.length === 0,
    };
    for (const line of lines.slice(1)) {
      if (line.startsWith("HEAD ")) entry.head = line.slice(5);
      else if (line.startsWith("branch "))
        entry.branch = line.slice(7).replace(/^refs\/heads\//, "");
      else if (line === "bare") entry.bare = true;
      else if (line === "detached") entry.detached = true;
      else if (line === "locked" || line.startsWith("locked ")) entry.locked = true;
      else if (line === "prunable" || line.startsWith("prunable ")) entry.prunable = true;
    }
    out.push(entry);
  }
  return out;
}

/**
 * Há um run vivo do hx neste worktree? Um `process.json` em `.ai/runs/*` cujo pid vive e, com
 * `/proc`, tem o mesmo `starttime` gravado (pid reciclado não é o run).
 */
export function liveRunIn(worktree: string): boolean {
  const runs = join(worktree, ".ai", "runs");
  let ids: string[];
  try {
    ids = readdirSync(runs);
  } catch {
    return false;
  }
  for (const id of ids) {
    const info = readProcessInfo(join(runs, id));
    if (!info || !pidAlive(info.pid)) continue;
    const start = procStartOf(info.pid);
    if (info.procStart === undefined || start === undefined || start === info.procStart)
      return true;
  }
  return false;
}

export type SkipReason =
  | "main_checkout"
  | "bare"
  | "detached"
  | "locked"
  | "missing"
  | "target_branch"
  | "unmerged"
  | "dirty"
  | "in_use"
  | "archive_failed"
  | "remove_failed";

export interface CleanOptions {
  /** Branch alvo (nome curto): a própria nunca sai. */
  target: string;
  /** Ref ou sha do alvo contra o qual "integrada" é medida (ex.: `refs/remotes/origin/main`). */
  targetRef: string;
  dryRun?: boolean;
  /** Há run vivo neste worktree? Padrão: `liveRunIn`. */
  inUse?: (path: string) => boolean;
}

export interface CleanResult {
  /** Removidos (ou, com `dryRun`, que seriam removidos), com a branch apagada. */
  removed: { path: string; branch: string }[];
  skipped: { path: string; branch?: string; reason: SkipReason; detail?: string }[];
  /** Branches locais integradas que não puderam ser apagadas depois da remoção. */
  branchErrors: { branch: string; detail: string }[];
  /**
   * Runs (`.ai/runs/<id>`) de cada worktree removido copiados para o `.ai/runs/` do checkout
   * principal (com `dryRun`, os que seriam); `existing` são os que já estavam lá e ficaram.
   * Só worktrees com algum run aparecem.
   */
  archived: { path: string; runs: string[]; existing: string[] }[];
}

/** O que `archiveRuns` copiou (ou copiaria) e o que já existia no destino. */
export interface ArchivedRuns {
  runs: string[];
  existing: string[];
}

/**
 * Copia `.ai/runs/*` de `worktree` para `.ai/runs/` de `mainPath`, sem sobrescrever entrada que
 * já existe lá. `dryRun` só lista. Mesmo diretório nos dois lados (link) não copia nada. Lança
 * se uma cópia falhar — quem chama mantém o worktree.
 */
export function archiveRuns(worktree: string, mainPath: string, dryRun = false): ArchivedRuns {
  const src = join(worktree, ".ai", "runs");
  const dest = join(mainPath, ".ai", "runs");
  const out: ArchivedRuns = { runs: [], existing: [] };
  let ids: string[];
  try {
    ids = readdirSync(src).sort();
  } catch {
    return out;
  }
  if (existsSync(dest) && realpathSync(dest) === realpathSync(src)) return out;
  if (ids.length && !dryRun) mkdirSync(dest, { recursive: true });
  for (const id of ids) {
    if (existsSync(join(dest, id))) {
      out.existing.push(id);
      continue;
    }
    if (!dryRun)
      cpSync(join(src, id), join(dest, id), {
        recursive: true,
        errorOnExist: true,
        force: false,
        preserveTimestamps: true,
      });
    out.runs.push(id);
  }
  return out;
}

/**
 * ADR-0044: a branch entrou no alvo por merge — a ponta é alcançável do alvo e NÃO está na
 * linha de primeiro pai dele. Uma branch recém-criada do alvo (ponta na linha de primeiro pai,
 * nada próprio) não conta: o worktree dela é trabalho que ainda vai começar.
 */
async function mergedTips(
  repoRoot: string,
  targetRef: string,
): Promise<{ all: Set<string>; firstParent: Set<string> }> {
  const lines = async (args: string[]) => {
    const r = await git(repoRoot, args);
    if (r.code !== 0) throw new Error(`git ${args[0]} falhou: ${r.stderr.trim()}`);
    return new Set(r.stdout.split("\n").filter(Boolean));
  };
  return {
    all: await lines(["rev-list", targetRef]),
    firstParent: await lines(["rev-list", "--first-parent", targetRef]),
  };
}

/**
 * ADR-0044: remove os worktrees cuja branch já entrou no alvo, limpos, sem trava, que não são o
 * checkout principal nem estão em uso por um run vivo; apaga a branch local integrada. Os demais
 * ficam, com o motivo. `dryRun` só lista. Nunca lança por um worktree: o erro vira `skipped`.
 */
export async function cleanMergedWorktrees(
  repoRoot: string,
  opts: CleanOptions,
): Promise<CleanResult> {
  const result: CleanResult = { removed: [], skipped: [], branchErrors: [], archived: [] };
  const entries = await listWorktrees(repoRoot);
  const mainPath = entries[0]?.path ?? repoRoot;
  const tips = await mergedTips(mainPath, opts.targetRef);
  const inUse = opts.inUse ?? liveRunIn;
  let prune = false;
  for (const e of entries) {
    const skip = (reason: SkipReason, detail?: string) =>
      result.skipped.push({
        path: e.path,
        ...(e.branch ? { branch: e.branch } : {}),
        reason,
        ...(detail ? { detail } : {}),
      });
    if (e.main) skip("main_checkout");
    else if (e.bare) skip("bare");
    else if (e.prunable) {
      prune = true;
      skip("missing", "git worktree prune");
    } else if (e.detached || !e.branch || !e.head) skip("detached");
    else if (e.locked) skip("locked");
    else if (e.branch === opts.target) skip("target_branch");
    else if (!tips.all.has(e.head) || tips.firstParent.has(e.head)) skip("unmerged");
    else {
      const status = await git(e.path, ["status", "--porcelain"]);
      if (status.code !== 0) skip("dirty", status.stderr.trim().slice(0, 200));
      else if (status.stdout.trim() !== "") skip("dirty");
      else if (inUse(e.path)) skip("in_use");
      else if (opts.dryRun) {
        result.removed.push({ path: e.path, branch: e.branch });
        noteArchived(result, e.path, archiveRuns(e.path, mainPath, true));
      } else {
        let archived: ArchivedRuns;
        try {
          archived = archiveRuns(e.path, mainPath);
        } catch (err) {
          skip("archive_failed", String(err instanceof Error ? err.message : err).slice(0, 200));
          continue;
        }
        noteArchived(result, e.path, archived);
        // Sem `--force`: o git recusa o worktree com mudança ou arquivo novo que surgiu agora.
        const rm = await git(mainPath, ["worktree", "remove", e.path]);
        if (rm.code !== 0) skip("remove_failed", rm.stderr.trim().slice(0, 200));
        else {
          result.removed.push({ path: e.path, branch: e.branch });
          await deleteMergedBranch(mainPath, e.branch, e.head, result);
        }
      }
    }
  }
  if (prune && !opts.dryRun) await git(mainPath, ["worktree", "prune"]);
  return result;
}

function noteArchived(result: CleanResult, path: string, a: ArchivedRuns): void {
  if (a.runs.length || a.existing.length) result.archived.push({ path, ...a });
}

/**
 * Apaga a branch local já integrada, só se ela ainda aponta para a ponta verificada (`update-ref`
 * com o valor antigo: se alguém a moveu no meio, nada sai). Remove também a seção de config dela.
 */
export async function deleteMergedBranch(
  repoRoot: string,
  branch: string,
  tip: string,
  result: Pick<CleanResult, "branchErrors">,
): Promise<boolean> {
  const r = await git(repoRoot, ["update-ref", "-d", `refs/heads/${branch}`, tip]);
  if (r.code !== 0) {
    result.branchErrors.push({ branch, detail: r.stderr.trim().slice(0, 200) });
    return false;
  }
  await git(repoRoot, ["config", "--remove-section", `branch.${branch}`]);
  return true;
}
