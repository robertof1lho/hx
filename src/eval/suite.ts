// SPEC-0013 Q11: carrega uma suíte de `evals/<suite>/`.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { EvalCase, Suite } from "./types.ts";

/** Diretórios de caso: os que têm `task.md`; ordem alfabética (ids 01-…, 02-…). */
export function loadSuite(evalsDir: string, name: string): Suite {
  const dir = join(evalsDir, name);
  if (!existsSync(dir)) throw new Error(`suíte não encontrada: ${dir}`);
  const cases: EvalCase[] = [];
  const suiteUi = !existsSync(join(dir, "no-ui"));
  for (const id of readdirSync(dir).sort()) {
    const cdir = join(dir, id);
    if (!statSync(cdir).isDirectory() || !existsSync(join(cdir, "task.md"))) continue;
    const repoPath = join(cdir, "repo");
    const packed = existsSync(repoPath) && statSync(repoPath).isDirectory();
    let repo = "";
    let sha = "";
    if (!packed) {
      const ref = readFileSync(repoPath, "utf8").trim();
      const at = ref.lastIndexOf("@");
      if (at <= 0) throw new Error(`${cdir}/repo deve ser <repo>@<sha>, veio '${ref}'`);
      repo = ref.slice(0, at);
      sha = ref.slice(at + 1);
    }
    const reference = join(cdir, "reference");
    cases.push({
      id,
      dir: cdir,
      task: readFileSync(join(cdir, "task.md"), "utf8"),
      repo,
      sha,
      repoDir: packed ? repoPath : null,
      referenceDir: existsSync(reference) ? reference : null,
      checkPath: join(cdir, "check.sh"),
      ui: suiteUi && !existsSync(join(cdir, "no-ui")),
      overlayDir: existsSync(join(cdir, "overlay")) ? join(cdir, "overlay") : null,
    });
  }
  const overlay = join(dir, "overlay");
  return {
    name,
    dir,
    cases,
    overlayDir: existsSync(overlay) ? overlay : null,
    ui: suiteUi,
  };
}

/** Sobe a partir de `start` até achar um diretório que contenha `<repo>/`. */
export function findReposRoot(start: string, repo: string): string | null {
  let cur = resolve(start);
  for (;;) {
    if (existsSync(join(cur, repo))) return cur;
    const up = dirname(cur);
    if (up === cur) return null;
    cur = up;
  }
}
