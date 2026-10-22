// decisão: ADR-0038
// Commit "hx init": num repositório git ainda sem nenhum commit, os arquivos do próprio hx
// (`.hx/`, `.ai/` menos os runs, `docs/`, AGENTS.md, CLAUDE.md, `.gitignore`, `.mcp.json`) entram
// num commit próprio antes do primeiro run que trabalha. Sem isso, o `git add -A` do commit
// agêntico do primeiro run levaria tudo junto e o commit do trabalho deixaria de ser só o trabalho.
// Roda no host (o harness, não o modelo), sem hooks do repositório, só com os caminhos listados.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { type GitIdentity, resolveGitIdentity } from "../tools/agentic.ts";

/** Caminhos do hx que vão no commit "hx init" (os que existirem). */
export const HX_INIT_PATHS = [
  ".hx",
  ".ai",
  "docs",
  "AGENTS.md",
  "CLAUDE.md",
  ".gitignore",
  ".mcp.json",
];
/** Nunca versionados, mesmo se o `.gitignore` não os cobrir. */
const EXCLUDE = [":(exclude).ai/runs", ":(exclude).hx.lock"];
export const HX_INIT_MESSAGE = "hx init";

export type InitialCommit =
  | { status: "committed"; sha: string; paths: string[] }
  | { status: "skipped"; reason: "not_git" | "has_commits" | "nothing_to_commit" }
  | { status: "failed"; error: string };

function git(root: string, args: string[], env: Record<string, string> = {}) {
  const clean = { ...process.env, ...env };
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete clean[k];
  try {
    const p = Bun.spawnSync(["git", "-C", root, ...args], {
      stdout: "pipe",
      stderr: "pipe",
      env: clean,
      timeout: 30_000,
      windowsHide: true,
    });
    return { code: p.exitCode ?? -1, out: p.stdout.toString(), err: p.stderr.toString() };
  } catch (e) {
    return { code: -1, out: "", err: String(e) };
  }
}

/**
 * Faz o commit "hx init" quando `root` é um repositório git sem nenhum commit. Só os caminhos do
 * hx; o que a pessoa já tinha no índice ou fora deles fica como estava.
 */
export function ensureInitialCommit(
  root: string,
  identity: GitIdentity = resolveGitIdentity(root),
): InitialCommit {
  if (git(root, ["rev-parse", "--is-inside-work-tree"]).out.trim() !== "true")
    return { status: "skipped", reason: "not_git" };
  if (git(root, ["rev-parse", "--verify", "--quiet", "HEAD"]).code === 0)
    return { status: "skipped", reason: "has_commits" };
  const paths = HX_INIT_PATHS.filter((p) => existsSync(join(root, p)));
  if (!paths.length) return { status: "skipped", reason: "nothing_to_commit" };
  // Excluir um caminho que o `.gitignore` já ignora faz o `git add` falhar ("paths are ignored").
  const exclude = EXCLUDE.filter(
    (e) => git(root, ["check-ignore", "-q", e.replace(":(exclude)", "")]).code !== 0,
  );
  const spec = ["--", ...paths, ...exclude];
  const add = git(root, ["add", ...spec]);
  if (add.code !== 0) return { status: "failed", error: add.err.trim() || "git add falhou" };
  const staged = git(root, ["diff", "--cached", "--name-only", ...spec]).out.trim();
  if (!staged) return { status: "skipped", reason: "nothing_to_commit" };
  const env = {
    GIT_AUTHOR_NAME: identity.name,
    GIT_AUTHOR_EMAIL: identity.email,
    GIT_COMMITTER_NAME: identity.name,
    GIT_COMMITTER_EMAIL: identity.email,
  };
  const commit = git(
    root,
    [
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--no-verify",
      "-q",
      "-m",
      HX_INIT_MESSAGE,
      ...spec,
    ],
    env,
  );
  if (commit.code !== 0)
    return { status: "failed", error: commit.err.trim() || "git commit falhou" };
  const sha = git(root, ["rev-parse", "HEAD"]).out.trim();
  return { status: "committed", sha, paths: staged.split("\n") };
}
