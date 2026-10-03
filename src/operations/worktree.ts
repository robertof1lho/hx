// Q30 (SPEC-0013): isolamento por worktree git para filhos de `spawn_team`.
// Cada filho trabalha num `git worktree add --detach` próprio, criado de um commit
// de snapshot do working tree do pai (inclusive sujo e não rastreado). Ao fim o
// diff contra esse snapshot (commits do filho e arquivos novos incluídos) vira
// patch, o worktree é removido e o pai aplica os patches em sequência no repo
// principal, com `git apply --check` antes de cada um, para nunca deixar o
// principal meio-aplicado.
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { isAbsolute, join } from "node:path";

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

export async function git(
  cwd: string,
  args: string[],
  stdin?: string,
  env?: Record<string, string>,
): Promise<GitResult> {
  const p = Bun.spawn(["git", ...args], {
    cwd,
    ...(env ? { env: { ...process.env, ...env } } : {}),
    stdin: stdin === undefined ? "ignore" : new TextEncoder().encode(stdin),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(p.stdout).text(),
    new Response(p.stderr).text(),
    p.exited,
  ]);
  return { code, stdout, stderr };
}

export interface ChildWorktree {
  path: string;
  /** Commit de snapshot do working tree do pai de onde o filho partiu. */
  base: string;
  /** Diff do worktree contra `base`: commits do filho, edições e arquivos novos. */
  patch(): Promise<string>;
  /** Remove o worktree (idempotente; nunca lança). */
  remove(): Promise<void>;
}

const SNAPSHOT_ID = {
  GIT_AUTHOR_NAME: "hx",
  GIT_AUTHOR_EMAIL: "hx@localhost",
  GIT_COMMITTER_NAME: "hx",
  GIT_COMMITTER_EMAIL: "hx@localhost",
};

/**
 * Commit (solto, sem ref) com o working tree atual de `repoRoot`: modificados e não
 * rastreados (respeitando `.gitignore`). Usa um índice temporário, então o índice,
 * o HEAD e os refs do pai ficam intactos.
 */
async function snapshotWorkingTree(repoRoot: string, scratch: string): Promise<string> {
  const env = { ...SNAPSHOT_ID, GIT_INDEX_FILE: join(scratch, "index") };
  const head = await git(repoRoot, ["rev-parse", "--verify", "-q", "HEAD^{commit}"]);
  const parent = head.code === 0 ? head.stdout.trim() : "";
  const steps: string[][] = [...(parent ? [["read-tree", parent]] : []), ["add", "-A", "--", "."]];
  for (const args of steps) {
    const r = await git(repoRoot, args, undefined, env);
    if (r.code !== 0) throw new Error(`snapshot do working tree falhou: ${r.stderr.trim()}`);
  }
  const tree = await git(repoRoot, ["write-tree"], undefined, env);
  if (tree.code !== 0) throw new Error(`git write-tree falhou: ${tree.stderr.trim()}`);
  const commit = await git(
    repoRoot,
    [
      "commit-tree",
      tree.stdout.trim(),
      ...(parent ? ["-p", parent] : []),
      "-m",
      "hx: base do filho",
    ],
    undefined,
    env,
  );
  if (commit.code !== 0) throw new Error(`git commit-tree falhou: ${commit.stderr.trim()}`);
  return commit.stdout.trim();
}

/**
 * Auditoria R7: o `node_modules` do filho é uma CÓPIA (`cp -a --reflink=auto`), não um
 * symlink — pelo symlink, o shell do filho (`run_command`, que não passa pelo Sandbox)
 * criava, apagava e alterava arquivos no `node_modules` do pai. Em btrfs/xfs a cópia é
 * CoW (instantânea); nos demais é cópia em disco. Sem `cp` GNU ou se a cópia falhar, o
 * filho roda sem dependências instaladas — nunca com acesso ao `node_modules` do pai.
 */
export async function copyNodeModules(repoRoot: string, dest: string): Promise<void> {
  const nm = join(repoRoot, "node_modules");
  if (!existsSync(nm) || existsSync(dest)) return;
  try {
    // realpath: se o próprio node_modules do pai for symlink, copia o conteúdo, não o link
    const p = Bun.spawn(["cp", "-a", "--reflink=auto", `${realpathSync(nm)}/.`, dest], {
      stdout: "ignore",
      stderr: "ignore",
    });
    if ((await p.exited) !== 0) rmSync(dest, { recursive: true, force: true });
  } catch {
    rmSync(dest, { recursive: true, force: true });
  }
}

// Exclui a cópia do node_modules do patch. Não é `:!node_modules`: nomear literalmente um
// caminho ignorado pelo .gitignore faz o `git add` sair 1; o colchete evita o literal.
const NO_NODE_MODULES = ":(exclude,glob)node_module[s]/**";

/**
 * Diretório dos worktrees de filho: dentro do `.git` comum do repo, no mesmo sistema de
 * arquivos do `node_modules` — o reflink da cópia só vale no mesmo FS, e um tmpfs em
 * `/tmp` faria cada filho custar RAM do tamanho do `node_modules`.
 */
async function scratchRoot(repoRoot: string): Promise<string> {
  const r = await git(repoRoot, ["rev-parse", "--git-common-dir"]);
  if (r.code !== 0) throw new Error(`git rev-parse --git-common-dir falhou: ${r.stderr.trim()}`);
  const common = r.stdout.trim();
  const dir = join(isAbsolute(common) ? common : join(repoRoot, common), "hx-worktrees");
  mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Cria um worktree destacado a partir do working tree atual de `repoRoot` (o filho
 * vê o que o pai vê, inclusive sujo); `node_modules` por cópia (`copyNodeModules`).
 */
export async function addWorktree(repoRoot: string, label: string): Promise<ChildWorktree> {
  const scratch = mkdtempSync(join(await scratchRoot(repoRoot), "wt-"));
  const path = join(scratch, label.replace(/[^A-Za-z0-9_.-]/g, "_"));
  let baseSha: string;
  try {
    baseSha = await snapshotWorkingTree(repoRoot, scratch);
    const r = await git(repoRoot, ["worktree", "add", "--detach", path, baseSha]);
    if (r.code !== 0) throw new Error(`git worktree add falhou: ${r.stderr.trim()}`);
  } catch (e) {
    rmSync(scratch, { recursive: true, force: true });
    throw e;
  }
  await copyNodeModules(repoRoot, join(path, "node_modules"));
  let removed = false;
  return {
    path,
    base: baseSha,
    async patch() {
      // Contra a BASE gravada, não contra o HEAD: se o filho commitou, `diff HEAD`
      // seria vazio e o trabalho se perderia. intent-to-add faz os não rastreados
      // aparecerem no diff; a cópia do node_modules fica fora.
      const add = await git(path, ["add", "-A", "--intent-to-add", "--", ".", NO_NODE_MODULES]);
      if (add.code !== 0)
        throw new Error(`git add no worktree falhou (${add.code}): ${add.stderr.trim()}`);
      const d = await git(path, ["diff", "--binary", baseSha, "--", ".", NO_NODE_MODULES]);
      if (d.code !== 0) throw new Error(`git diff no worktree falhou: ${d.stderr.trim()}`);
      return d.stdout;
    },
    async remove() {
      if (removed) return;
      removed = true;
      await git(repoRoot, ["worktree", "remove", "--force", path]);
      rmSync(scratch, { recursive: true, force: true });
      await git(repoRoot, ["worktree", "prune"]);
    },
  };
}

export interface ApplyOutcome {
  label: string;
  ok: boolean;
  detail: string;
}

/** Aplica patches em ordem; um patch que não aplica limpo é recusado inteiro. */
export async function applyPatches(
  repoRoot: string,
  patches: { label: string; patch: string }[],
): Promise<ApplyOutcome[]> {
  const out: ApplyOutcome[] = [];
  for (const { label, patch } of patches) {
    if (!patch.trim()) {
      out.push({ label, ok: true, detail: "sem mudanças" });
      continue;
    }
    const check = await git(repoRoot, ["apply", "--check", "--binary", "-"], patch);
    if (check.code !== 0) {
      out.push({ label, ok: false, detail: `CONFLITO: ${check.stderr.trim()}` });
      continue;
    }
    const a = await git(repoRoot, ["apply", "--binary", "-"], patch);
    out.push(
      a.code === 0
        ? { label, ok: true, detail: "aplicado" }
        : { label, ok: false, detail: `CONFLITO: ${a.stderr.trim()}` },
    );
  }
  return out;
}
