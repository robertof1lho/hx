// SPEC-0013 Q11: cada tentativa roda numa cópia descartável do repo@sha.
// `git clone` local + checkout do sha: o repo de origem (e o seu main) não é tocado.
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { copyNodeModules } from "../operations/worktree.ts";
import type { EvalCase, Workspaces } from "./types.ts";

async function git(args: string[], cwd?: string): Promise<void> {
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [err, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`git ${args.join(" ")} falhou (${code}): ${err.trim()}`);
}

/**
 * Base das salas: em DISCO (`HX_EVAL_DIR`, padrão `~/.cache/hx/eval`), não no `/tmp` —
 * que pode ser tmpfs, onde cada cópia do `node_modules` custaria RAM. No mesmo FS do repo
 * de origem (btrfs/xfs) a cópia por reflink é instantânea e não ocupa espaço.
 */
function evalBase(): string {
  const base = process.env.HX_EVAL_DIR || join(homedir(), ".cache", "hx", "eval");
  mkdirSync(base, { recursive: true });
  return base;
}

/**
 * Como a sala recebe o `node_modules` da origem. `copy` (padrão, o eval de verdade): cópia
 * reflink — dentro do jail um symlink que sai da raiz não é montado. `link`: symlink, para
 * os testes da suíte, que não rodam no jail; copiar 300 MB de arquivos a cada sala de teste
 * custava CPU (picos com várias suítes em paralelo) sem testar nada a mais.
 */
export interface WorkspaceOpts {
  nodeModules?: "copy" | "link";
}

const EVAL_GIT = ["-c", "user.name=hx-eval", "-c", "user.email=hx-eval@invalid"];

async function bunInstall(work: string): Promise<void> {
  const proc = Bun.spawn(["bun", "install", "--frozen-lockfile", "--silent"], {
    cwd: work,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [err, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`bun install falhou em ${work} (${code}): ${err.trim()}`);
}

/**
 * Q59: caso empacotado (`<caso>/repo/`). A árvore inicial vira o commit raiz de um repo novo
 * (base dos diffs de escopo e de testes do oráculo: `git rev-list --max-parents=0 HEAD`), as
 * sobreposições entram num segundo commit e as dependências vêm do `bun.lock` do próprio caso.
 */
async function preparePacked(c: EvalCase, overlayDir: string | null): Promise<string> {
  const dir = mkdtempSync(join(evalBase(), `hx-eval-${c.id}-`));
  const work = join(dir, "repo");
  cpSync(c.repoDir as string, work, { recursive: true });
  await git(["init", "--quiet", "--initial-branch=main"], work);
  // `-f`: as fixtures reais ficam sob `.ai/runs/`, que o `.gitignore` do projeto ignora (no
  // repo de origem foram versionadas à força); sem elas no commit raiz o oráculo não veria
  // edição de fixture.
  await git(["add", "-A", "-f"], work);
  await git([...EVAL_GIT, "commit", "--quiet", "-m", `eval: árvore inicial de ${c.id}`], work);
  if (overlayDir) cpSync(overlayDir, work, { recursive: true });
  if (c.overlayDir) cpSync(c.overlayDir, work, { recursive: true });
  if (overlayDir || c.overlayDir) {
    await git(["add", "-A"], work);
    await git(
      [...EVAL_GIT, "commit", "--quiet", "--allow-empty", "-m", "eval: sobreposição da suíte"],
      work,
    );
  }
  if (existsSync(join(work, "bun.lock"))) await bunInstall(work);
  return work;
}

/** Q59: a solução de referência do caso por cima da sala (só nos testes e no `--check-oracles`). */
export function applyReferenceDir(c: EvalCase, work: string): void {
  if (!c.referenceDir) throw new Error(`caso ${c.id} sem reference/`);
  cpSync(c.referenceDir, work, { recursive: true });
}

export function gitWorkspaces(
  reposRoot: string,
  overlayDir: string | null,
  opts: WorkspaceOpts = {},
): Workspaces {
  return {
    async prepare(c: EvalCase): Promise<string> {
      if (c.repoDir) return preparePacked(c, overlayDir);
      const src = join(reposRoot, c.repo);
      if (!existsSync(src)) throw new Error(`repo do caso ${c.id} não encontrado: ${src}`);
      const dir = mkdtempSync(join(evalBase(), `hx-eval-${c.id}-`));
      const work = join(dir, c.repo);
      await git(["clone", "--quiet", "--no-checkout", src, work]);
      await git(["checkout", "--quiet", "--detach", c.sha], work);
      if (overlayDir) cpSync(overlayDir, work, { recursive: true });
      // sobreposição do caso (bug plantado etc.): vem depois e vence a da suíte
      if (c.overlayDir) cpSync(c.overlayDir, work, { recursive: true });
      // A sobreposição vai commitada: o `git diff` do agente (e o do revisor) começa vazio.
      // Sem isso, um bug plantado apareceria como diff e entregaria a resposta. Os oráculos
      // medem sempre contra o sha do caso (`repo`), que continua sendo o pai deste commit.
      if (overlayDir || c.overlayDir) {
        await git(["add", "-A"], work);
        await git(
          [
            "-c",
            "user.name=hx-eval",
            "-c",
            "user.email=hx-eval@invalid",
            "commit",
            "--quiet",
            "--allow-empty",
            "-m",
            "eval: sobreposição da suíte",
          ],
          work,
        );
      }
      // Dependências não versionadas: CÓPIA do node_modules da origem, não symlink — dentro do
      // jail um symlink que sai da raiz não é montado (jail.ts `mountPath`) e a sala ficava
      // sem dependências; a cópia também impede o agente de alterar o node_modules da origem.
      if (opts.nodeModules === "link") {
        const nm = join(src, "node_modules");
        const dest = join(work, "node_modules");
        if (existsSync(nm) && !existsSync(dest)) symlinkSync(nm, dest, "dir");
      } else {
        await copyNodeModules(src, join(work, "node_modules"));
      }
      return work;
    },
    async dispose(work: string): Promise<void> {
      rmSync(join(work, ".."), { recursive: true, force: true });
    },
  };
}
