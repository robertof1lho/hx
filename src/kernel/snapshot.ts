// SPEC-0013 Q25: snapshot git sombra e revert.
// O snapshot vive num repositório git SEPARADO (`--git-dir` próprio, índice próprio)
// com a árvore do projeto como work-tree: o índice, as refs e o `git stash` do
// usuário nunca são tocados. O revert restaura só os caminhos que mudaram desde o
// snapshot (editados, apagados ou criados) — o resto da árvore fica intacto.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

/** Pasta do repositório sombra dentro do diretório do run. */
export const SNAPSHOT_DIR = "snapshot.git";

export interface Snapshot {
  commit: string;
  gitDir: string;
}

function shadowGit(root: string, gitDir: string, args: string[]): string {
  // ambiente limpo de GIT_*: um hook/terminal com GIT_DIR exportado não pode
  // redirecionar a operação para o repositório do usuário.
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !k.startsWith("GIT_")) env[k] = v;
  }
  env.GIT_DIR = gitDir;
  env.GIT_WORK_TREE = root;
  const r = Bun.spawnSync(
    [
      "git",
      "-c",
      "user.name=hx",
      "-c",
      "user.email=hx@localhost",
      "-c",
      "core.autocrlf=false",
      ...args,
    ],
    { cwd: root, env, stdout: "pipe", stderr: "pipe" },
  );
  if (r.exitCode !== 0) {
    throw new Error(`snapshot: git ${args[0]} falhou: ${r.stderr.toString().trim()}`);
  }
  return r.stdout.toString();
}

/** Tira o snapshot da árvore de `root` em `gitDir` (criado se preciso). */
export function takeSnapshot(root: string, gitDir: string): Snapshot {
  mkdirSync(gitDir, { recursive: true });
  shadowGit(root, gitDir, ["init", "-q"]);
  // o próprio repositório sombra e os runs não entram no snapshot
  const self = relative(root, gitDir).split("\\").join("/");
  mkdirSync(join(gitDir, "info"), { recursive: true });
  writeFileSync(join(gitDir, "info", "exclude"), `/${self}/\n/.ai/runs/\n/.hx/runs/\n`, "utf8");
  shadowGit(root, gitDir, ["add", "-A"]);
  shadowGit(root, gitDir, ["commit", "-q", "--allow-empty", "--no-verify", "-m", "hx snapshot"]);
  const commit = shadowGit(root, gitDir, ["rev-parse", "HEAD"]).trim();
  return { commit, gitDir };
}

/**
 * Restaura em `root` os caminhos que mudaram desde o snapshot e devolve a lista.
 * Arquivo criado depois do snapshot é apagado; editado ou apagado volta ao conteúdo
 * do snapshot. Depois do revert, o diff contra o snapshot é vazio.
 */
export function revertSnapshot(root: string, gitDir: string): string[] {
  shadowGit(root, gitDir, ["add", "-A"]);
  const out = shadowGit(root, gitDir, [
    "diff",
    "--cached",
    "--name-status",
    "--no-renames",
    "-z",
    "HEAD",
  ]);
  const fields = out.split("\0").filter(Boolean);
  const added: string[] = [];
  const restore: string[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const status = fields[i] ?? "";
    const path = fields[i + 1] ?? "";
    if (status === "A") added.push(path);
    else restore.push(path);
  }
  for (const path of added) rmSync(join(root, path), { force: true });
  if (restore.length) shadowGit(root, gitDir, ["checkout", "HEAD", "--", ...restore]);
  shadowGit(root, gitDir, ["read-tree", "HEAD"]);
  return [...added, ...restore];
}
