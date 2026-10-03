// Q30 (SPEC-0013): isolamento por worktree git para filhos de `spawn_team`.
// Cada filho trabalha num `git worktree add --detach` próprio; ao fim o diff
// (inclusive arquivos novos) vira patch, o worktree é removido e o pai aplica
// os patches em sequência no repo principal, com `git apply --check` antes de
// cada um, para nunca deixar o principal meio-aplicado.
import { existsSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

export async function git(cwd: string, args: string[], stdin?: string): Promise<GitResult> {
  const p = Bun.spawn(["git", ...args], {
    cwd,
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
  /** Diff do worktree contra o HEAD de origem, incluindo arquivos novos. */
  patch(): Promise<string>;
  /** Remove o worktree (idempotente; nunca lança). */
  remove(): Promise<void>;
}

/** Cria um worktree destacado do HEAD de `repoRoot`; `node_modules` por symlink. */
export async function addWorktree(repoRoot: string, label: string): Promise<ChildWorktree> {
  const base = mkdtempSync(join(tmpdir(), "hx-wt-"));
  const path = join(base, label.replace(/[^A-Za-z0-9_.-]/g, "_"));
  const r = await git(repoRoot, ["worktree", "add", "--detach", path, "HEAD"]);
  if (r.code !== 0) {
    rmSync(base, { recursive: true, force: true });
    throw new Error(`git worktree add falhou: ${r.stderr.trim()}`);
  }
  const nm = join(repoRoot, "node_modules");
  if (existsSync(nm) && !existsSync(join(path, "node_modules"))) {
    try {
      symlinkSync(nm, join(path, "node_modules"), "dir");
    } catch {
      // sem symlink o filho ainda roda; só perde as dependências instaladas
    }
  }
  let removed = false;
  return {
    path,
    async patch() {
      // intent-to-add faz os arquivos novos aparecerem no diff; o symlink fica fora
      await git(path, ["add", "-A", "--intent-to-add", "--", ".", ":!node_modules"]);
      const d = await git(path, ["diff", "--binary", "HEAD", "--", ".", ":!node_modules"]);
      return d.stdout;
    },
    async remove() {
      if (removed) return;
      removed = true;
      await git(repoRoot, ["worktree", "remove", "--force", path]);
      rmSync(base, { recursive: true, force: true });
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
