// KIT X7: run que começa no meio de um `git merge` parado em conflito. O harness lê no host os
// arquivos em conflito e as mensagens de commit de cada lado desde o merge-base e as põe no
// `<run_context>`: a intenção de cada lado está nas mensagens, e o allowlist do projeto pode não
// ter `git log`. Só leitura; fora de git ou sem MERGE_HEAD, nada.
import { readFileSync } from "node:fs";
import type { MergeCommit, MergeInProgress } from "../prompts/run-context.ts";

/** Commits mostrados por lado (os mais novos); o resto vira uma contagem. */
const MAX_COMMITS = 20;
/** Caracteres por mensagem; uma mensagem longa não toma o contexto inteiro. */
const MAX_MESSAGE = 1000;

function git(root: string, args: string[]): string | null {
  const env = { ...process.env };
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete env[k];
  try {
    const p = Bun.spawnSync(["git", "-C", root, ...args], {
      stdout: "pipe",
      stderr: "pipe",
      env,
      timeout: 30_000,
      windowsHide: true,
    });
    return p.exitCode === 0 ? p.stdout.toString() : null;
  } catch {
    return null;
  }
}

function cut(message: string): string {
  const m = message.trim();
  return m.length > MAX_MESSAGE ? `${m.slice(0, MAX_MESSAGE)}… (truncated)` : m;
}

function side(root: string, range: string): { commits: MergeCommit[]; omitted: number } {
  const total = Number(git(root, ["rev-list", "--count", range])?.trim() ?? "0") || 0;
  const out = git(root, ["log", `-${MAX_COMMITS}`, "--format=%h%x1f%B%x1e", range]) ?? "";
  const commits = out
    .split("\x1e")
    .map((rec) => rec.replace(/^\n+/, ""))
    .filter((rec) => rec.includes("\x1f"))
    .map((rec) => {
      const [sha = "", message = ""] = rec.split("\x1f");
      return { sha, message: cut(message) };
    });
  return { commits, omitted: Math.max(0, total - commits.length) };
}

/** "Merge branch 'feature'" do MERGE_MSG; sem ele, o sha curto do MERGE_HEAD. */
function theirsName(root: string, mergeHead: string): string {
  const path = git(root, ["rev-parse", "--git-path", "MERGE_MSG"])?.trim();
  if (path) {
    try {
      const full = path.startsWith("/") ? path : `${root}/${path}`;
      const first = readFileSync(full, "utf8").split("\n")[0] ?? "";
      const m = /^Merge (?:remote-tracking )?branch '([^']+)'/.exec(first);
      if (m?.[1]) return m[1];
    } catch {
      // sem MERGE_MSG legível: fica o sha
    }
  }
  return mergeHead.slice(0, 7);
}

export function readMergeInProgress(root: string): MergeInProgress | null {
  const mergeHead = git(root, ["rev-parse", "-q", "--verify", "MERGE_HEAD"])?.trim();
  if (!mergeHead) return null;
  const base = git(root, ["merge-base", "HEAD", mergeHead])?.trim();
  if (!base) return null;
  const conflicted = (git(root, ["diff", "--name-only", "--diff-filter=U"]) ?? "")
    .split("\n")
    .filter(Boolean);
  const ours = side(root, `${base}..HEAD`);
  const theirs = side(root, `${base}..${mergeHead}`);
  return {
    conflicted,
    ours: ours.commits,
    theirs: theirs.commits,
    omittedOurs: ours.omitted,
    omittedTheirs: theirs.omitted,
    theirsRef: theirsName(root, mergeHead),
  };
}
