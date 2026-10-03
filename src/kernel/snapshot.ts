// SPEC-0013 Q25: snapshot git sombra e revert.
// O snapshot vive num repositório git SEPARADO (`--git-dir` próprio, índice próprio)
// com a árvore do projeto como work-tree: o índice, as refs e o `git stash` do
// usuário nunca são tocados. Ao fim do run, `sealSnapshot` grava o estado final em
// `refs/hx/final`; o revert desfaz só os caminhos que o run mudou (snapshot → selo)
// e cujo estado atual ainda é o deixado pelo run. Trabalho do usuário feito depois
// do run é preservado e listado como conflito.
// Segredos de arquivo (política de `operations/secrets.ts`) nunca entram no sombra —
// nem como objeto solto —, mesmo que o `.gitignore` do projeto não os ignore; por isso o
// revert também nunca os apaga nem altera.
import { existsSync, lstatSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { isSecretPath } from "../operations/secrets.ts";

/** Pasta do repositório sombra dentro do diretório do run. */
export const SNAPSHOT_DIR = "snapshot.git";

export interface Snapshot {
  commit: string;
  gitDir: string;
}

function shadowGit(root: string, gitDir: string, args: string[], input?: string): string {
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
    {
      cwd: root,
      env,
      stdin: input === undefined ? "ignore" : new TextEncoder().encode(input),
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  if (r.exitCode !== 0) {
    throw new Error(`snapshot: git ${args[0]} falhou: ${r.stderr.toString().trim()}`);
  }
  return r.stdout.toString();
}

/**
 * `git add -A` sem segredos: lista o que mudou contra o índice sombra (modificados,
 * apagados e novos não ignorados), descarta os caminhos de segredo e só então grava no
 * índice. Filtrar ANTES do `add` é o que impede o blob do segredo de chegar ao objeto.
 */
function stageTree(root: string, gitDir: string): void {
  const out = shadowGit(root, gitDir, [
    "ls-files",
    "-z",
    "--modified",
    "--deleted",
    "--others",
    "--exclude-standard",
  ]);
  const add = new Set<string>();
  const remove = new Set<string>();
  for (const raw of out.split("\0")) {
    // repositório aninhado aparece como `dir/`: entra como gitlink, como no `add -A`
    const path = raw.endsWith("/") ? raw.slice(0, -1) : raw;
    if (!path || isSecretPath(path)) continue;
    // apagado, ou arquivo que virou diretório comum: sai do índice (os arquivos de dentro
    // chegam como `--others`); o resto é gravado, com `--replace` para diretório→arquivo
    let gone: boolean;
    try {
      const st = lstatSync(join(root, path));
      gone = st.isDirectory() && !existsSync(join(root, path, ".git"));
    } catch {
      gone = true;
    }
    (gone ? remove : add).add(path);
  }
  const feed = (set: Set<string>) => `${[...set].join("\0")}\0`;
  if (remove.size)
    shadowGit(root, gitDir, ["update-index", "--force-remove", "-z", "--stdin"], feed(remove));
  if (add.size)
    shadowGit(root, gitDir, ["update-index", "--add", "--replace", "-z", "--stdin"], feed(add));
}

/** Tira o snapshot da árvore de `root` em `gitDir` (criado se preciso). */
export function takeSnapshot(root: string, gitDir: string): Snapshot {
  mkdirSync(gitDir, { recursive: true });
  shadowGit(root, gitDir, ["init", "-q"]);
  // o próprio repositório sombra e os runs não entram no snapshot
  const self = relative(root, gitDir).split("\\").join("/");
  mkdirSync(join(gitDir, "info"), { recursive: true });
  writeFileSync(join(gitDir, "info", "exclude"), `/${self}/\n/.ai/runs/\n/.hx/runs/\n`, "utf8");
  stageTree(root, gitDir);
  shadowGit(root, gitDir, ["commit", "-q", "--allow-empty", "--no-verify", "-m", "hx snapshot"]);
  const commit = shadowGit(root, gitDir, ["rev-parse", "HEAD"]).trim();
  return { commit, gitDir };
}

/** Ref do repositório sombra com o estado da árvore ao FIM do run. */
export const FINAL_REF = "refs/hx/final";

/**
 * Sela o fim do run: grava a árvore atual como commit filho do snapshot em
 * `refs/hx/final`. O revert só desfaz o que o run mudou (snapshot → selo).
 */
export function sealSnapshot(root: string, gitDir: string): string {
  stageTree(root, gitDir);
  const tree = shadowGit(root, gitDir, ["write-tree"]).trim();
  const commit = shadowGit(root, gitDir, [
    "commit-tree",
    tree,
    "-p",
    "HEAD",
    "-m",
    "hx fim do run",
  ]).trim();
  shadowGit(root, gitDir, ["update-ref", FINAL_REF, commit]);
  shadowGit(root, gitDir, ["read-tree", "HEAD"]);
  return commit;
}

export interface RevertPlan {
  /** Caminhos que o run mudou e que voltam ao estado do snapshot. */
  reverted: string[];
  /** Caminhos que o run mudou mas que foram alterados depois do run: preservados. */
  conflicts: string[];
}

function hasRef(root: string, gitDir: string, ref: string): boolean {
  try {
    shadowGit(root, gitDir, ["rev-parse", "--verify", "-q", `${ref}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

/** Caminhos em que a árvore atual difere de `rev` (índice sombra = árvore atual). */
function changedSince(root: string, gitDir: string, rev: string): Set<string> {
  const out = shadowGit(root, gitDir, [
    "diff",
    "--cached",
    "--name-only",
    "--no-renames",
    "-z",
    rev,
  ]);
  return new Set(out.split("\0").filter(Boolean));
}

/**
 * Desfaz em `root` só o que o run mudou (snapshot → selo final). Um caminho só é
 * restaurado se o estado atual ainda é o que o run deixou; o que foi alterado
 * depois do run (edição do usuário, arquivo recriado) é preservado e listado em
 * `conflicts`. Arquivos que o run não tocou nunca são lidos nem escritos.
 * Sem selo final (run em andamento ou interrompido) o revert é recusado.
 * Com `dryRun`, só calcula o plano.
 */
export function revertSnapshot(
  root: string,
  gitDir: string,
  opts: { dryRun?: boolean } = {},
): RevertPlan {
  if (!hasRef(root, gitDir, FINAL_REF)) {
    throw new Error(
      "snapshot sem selo de fim de run (run em andamento ou interrompido): revert recusado",
    );
  }
  // o que o run mudou, com o tipo (A = criado pelo run)
  const out = shadowGit(root, gitDir, [
    "diff",
    "--name-status",
    "--no-renames",
    "-z",
    "HEAD",
    FINAL_REF,
  ]);
  const fields = out.split("\0").filter(Boolean);
  const runChanges: { status: string; path: string }[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    runChanges.push({ status: fields[i] ?? "", path: fields[i + 1] ?? "" });
  }
  // estado atual da árvore no índice sombra
  stageTree(root, gitDir);
  let plan: RevertPlan;
  try {
    const fromStart = changedSince(root, gitDir, "HEAD");
    const fromFinal = changedSince(root, gitDir, FINAL_REF);
    const remove: string[] = [];
    const restore: string[] = [];
    const conflicts: string[] = [];
    for (const { status, path } of runChanges) {
      if (!fromStart.has(path)) continue; // já está como no snapshot
      if (fromFinal.has(path))
        conflicts.push(path); // mexido depois do run
      else if (status === "A") remove.push(path);
      else restore.push(path);
    }
    if (!opts.dryRun) {
      for (const path of remove) rmSync(join(root, path), { force: true });
      if (restore.length) shadowGit(root, gitDir, ["checkout", "HEAD", "--", ...restore]);
    }
    plan = { reverted: [...remove, ...restore], conflicts };
  } finally {
    shadowGit(root, gitDir, ["read-tree", "HEAD"]);
  }
  return plan;
}
