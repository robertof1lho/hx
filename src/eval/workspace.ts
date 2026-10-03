// SPEC-0013 Q11: cada tentativa roda numa cópia descartável do repo@sha.
// `git clone` local + checkout do sha: o repo de origem (e o seu main) não é tocado.
import { cpSync, existsSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EvalCase, Workspaces } from "./types.ts";

async function git(args: string[], cwd?: string): Promise<void> {
  const proc = Bun.spawn(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  const [err, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`git ${args.join(" ")} falhou (${code}): ${err.trim()}`);
}

export function gitWorkspaces(reposRoot: string, overlayDir: string | null): Workspaces {
  return {
    async prepare(c: EvalCase): Promise<string> {
      const src = join(reposRoot, c.repo);
      if (!existsSync(src)) throw new Error(`repo do caso ${c.id} não encontrado: ${src}`);
      const dir = mkdtempSync(join(tmpdir(), `hx-eval-${c.id}-`));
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
      // dependências não versionadas: reaproveita as do repo de origem (só leitura na prática)
      const nm = join(src, "node_modules");
      if (existsSync(nm) && !existsSync(join(work, "node_modules"))) {
        symlinkSync(nm, join(work, "node_modules"), "dir");
      }
      return work;
    },
    async dispose(work: string): Promise<void> {
      rmSync(join(work, ".."), { recursive: true, force: true });
    },
  };
}
