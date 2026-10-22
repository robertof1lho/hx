// Situação de integração de uma branch de worktree no checkout principal (só leitura).
// `git merge-base --is-ancestor <ponta> <base>`: sai 0 quando a ponta da branch já está na base.
import type { GitRunner } from "./runs.ts";

/**
 * A ponta `tip` (sha) já está contida em `base` (sha)? null = não deu para saber. As pontas vêm
 * do `HEAD` de cada bloco de `git worktree list --porcelain`, então não há consulta extra por ref.
 */
export type MergedCheck = (root: string, tip: string, base: string) => boolean | null;

const SHA_RE = /^[0-9a-f]{4,64}$/;

/** Sem cache: uma chamada ao git por consulta. */
export function mergedVia(git: GitRunner): MergedCheck {
  return (root, tip, base) => {
    if (!SHA_RE.test(tip) || !SHA_RE.test(base)) return null;
    if (tip === base) return true;
    let out: string | null;
    try {
      out = git(["git", "-C", root, "merge-base", "--is-ancestor", tip, base]);
    } catch {
      return null;
    }
    // O runner devolve stdout (vazio) no código 0 e null em qualquer outro código.
    return out !== null;
  };
}

/**
 * Com cache pelo par de shas: a resposta para (ponta, base) nunca muda, então só um commit novo
 * em qualquer dos lados gera uma consulta nova. A TUI pede a lista a cada ~2 s.
 */
export function createMergedCache(git: GitRunner, max = 2000): MergedCheck {
  const check = mergedVia(git);
  const memo = new Map<string, boolean | null>();
  return (root, tip, base) => {
    const key = `${root}\0${tip}\0${base}`;
    if (memo.has(key)) return memo.get(key) ?? null;
    const v = check(root, tip, base);
    // Falha de leitura não fica guardada: tenta de novo na próxima lista.
    if (v === null) return null;
    if (memo.size >= max) memo.clear();
    memo.set(key, v);
    return v;
  };
}
