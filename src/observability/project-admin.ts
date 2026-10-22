// decisão: ADR-0039 (esquecer projeto no observatório e apagar os runs dele)
// `hx projects rm <raiz> [--runs] [--force]` e `hx projects show <raiz>` (o MCP usa o mesmo módulo).
// Esquecer = linha `project_forgotten` no registro central + a raiz na lista de ocultos do
// observatório (`$HX_HOME/observatorio/ocultos.json`, que cobre também os projetos do
// observatorio.toml). Com `--runs`, antes apaga cada `.ai/runs/<id>` do projeto e dos worktrees dele
// por `deleteRun` — nada fora dessas pastas é tocado: nem o código, nem o `.git`, nem a wiki.
// Nunca lança: todo resultado é uma mensagem em pt-BR para o operador.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { type AdminDeps, type AdminResult, deleteRun } from "./run-admin.ts";
import { appendRunIndexProject, insideRoot, readRunIndex } from "./run-index.ts";

/** Uma raiz oculta no observatório; `at` (ISO) deixa um run mais novo trazer de volta um projeto descoberto. */
export interface HiddenEntry {
  root: string;
  at: string;
}

export interface ProjectAdminResult extends AdminResult {
  deleted?: number;
  refused?: number;
}

export function hiddenListPath(home: string): string {
  return join(home, "observatorio", "ocultos.json");
}

/** Lista de ocultos; arquivo ausente ou ilegível = lista vazia. */
export function readHidden(home: string): HiddenEntry[] {
  try {
    const raw = JSON.parse(readFileSync(hiddenListPath(home), "utf8")) as { projects?: unknown };
    if (!Array.isArray(raw.projects)) return [];
    const out: HiddenEntry[] = [];
    for (const p of raw.projects as unknown[]) {
      if (typeof p !== "object" || p === null) continue;
      const { root, at } = p as Record<string, unknown>;
      if (typeof root === "string" && root)
        out.push({ root, at: typeof at === "string" ? at : "" });
    }
    return out;
  } catch {
    return [];
  }
}

/** Grava num temporário e renomeia: um leitor nunca vê o arquivo pela metade. */
function writeHidden(home: string, list: HiddenEntry[]): void {
  const path = hiddenListPath(home);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ v: 1, projects: list }, null, 2)}\n`, "utf8");
  renameSync(tmp, path);
}

/** Raiz absoluta sem barra final; vazia ou `/` é recusada. */
function normalizeRoot(root: string): string | null {
  if (!root.trim()) return null;
  const abs = resolve(root);
  return abs === "/" ? null : abs;
}

/** O projeto e os worktrees git dele (`git worktree list`); sem git, só a raiz. */
function projectTrees(root: string): string[] {
  const trees = new Set<string>([root]);
  try {
    const r = Bun.spawnSync(["git", "worktree", "list", "--porcelain"], {
      cwd: root,
      stdout: "pipe",
      stderr: "ignore",
      windowsHide: true,
    });
    if (r.exitCode === 0) {
      const all = [...r.stdout.toString().matchAll(/^worktree (.+)$/gm)].map((m) => m[1] ?? "");
      // O primeiro é o worktree principal. Esquecer um worktree ligado não leva o principal junto.
      const real = (p: string): string => {
        try {
          return realpathSync(p);
        } catch {
          return p;
        }
      };
      if (all[0] && real(all[0]) === real(root)) for (const t of all) if (t) trees.add(t);
    }
  } catch {
    // sem git: só a raiz
  }
  return [...trees];
}

/** Pastas candidatas a run: `<árvore>/.ai/runs/<id>` de cada árvore e as do registro sob a raiz. */
function runDirsOf(root: string, home: string): string[] {
  const dirs = new Set<string>();
  for (const tree of projectTrees(root)) {
    const runs = join(tree, ".ai", "runs");
    let names: string[] = [];
    try {
      names = readdirSync(runs);
    } catch {
      continue;
    }
    for (const n of names) {
      try {
        if (statSync(join(runs, n)).isDirectory()) dirs.add(join(runs, n));
      } catch {
        // sumiu no meio
      }
    }
  }
  for (const r of readRunIndex(home, { includeForgotten: true }))
    if (insideRoot(r.projectRoot, root) && existsSync(r.runDir)) dirs.add(r.runDir);
  return [...dirs].sort();
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/**
 * Esquece o projeto (some do observatório e de quem lista o registro). Com `deleteRuns`, apaga
 * antes os runs dele; run vivo ou pausado é recusado sem `force` e, havendo recusa, nada é esquecido.
 */
export async function forgetProject(
  root: string,
  opts: { deleteRuns?: boolean; force?: boolean },
  deps: AdminDeps,
): Promise<ProjectAdminResult> {
  try {
    const abs = normalizeRoot(root);
    if (abs === null) return { ok: false, message: `raiz de projeto inválida: "${root}"` };
    let deleted = 0;
    let refused = 0;
    const reasons: string[] = [];
    if (opts.deleteRuns) {
      if (!existsSync(abs))
        return { ok: false, message: `projeto ${abs} não existe: não há runs para apagar` };
      for (const dir of runDirsOf(abs, deps.home)) {
        const r = await deleteRun(dir, { force: opts.force === true }, deps);
        if (r.ok) deleted++;
        else if (r.state !== "not_found") {
          refused++;
          reasons.push(r.message);
        }
      }
      if (refused > 0) {
        return {
          ok: false,
          message: `projeto ${abs} não foi esquecido: ${plural(deleted, "run apagado", "runs apagados")}, ${plural(refused, "recusado", "recusados")} (${reasons.join("; ")})`,
          deleted,
          refused,
        };
      }
    }
    // A raiz e os worktrees git dela que vivem fora dela somem juntos.
    const targets = existsSync(abs) ? projectTrees(abs).map((t) => resolve(t)) : [abs];
    const at = new Date((deps.now ?? Date.now)()).toISOString();
    let hidden = readHidden(deps.home);
    for (const t of targets) {
      appendRunIndexProject(deps.home, "project_forgotten", t);
      hidden = hidden.filter((h) => h.root !== t);
      hidden.push({ root: t, at });
    }
    writeHidden(deps.home, hidden);
    const what = opts.deleteRuns
      ? `${plural(deleted, "run apagado", "runs apagados")}, 0 recusados`
      : "os runs ficam no disco";
    return {
      ok: true,
      message: `projeto ${abs} esquecido no observatório; ${what}`,
      deleted,
      refused,
    };
  } catch (e) {
    return { ok: false, message: `falha ao esquecer o projeto: ${String(e)}` };
  }
}

/** `hx projects show`: tira a raiz dos ocultos e desfaz o esquecimento no registro. */
export function showProject(root: string, deps: Pick<AdminDeps, "home">): AdminResult {
  try {
    const abs = normalizeRoot(root);
    if (abs === null) return { ok: false, message: `raiz de projeto inválida: "${root}"` };
    const targets = existsSync(abs) ? projectTrees(abs).map((t) => resolve(t)) : [abs];
    const hidden = readHidden(deps.home);
    const rest = hidden.filter((h) => !targets.includes(h.root));
    if (rest.length !== hidden.length) writeHidden(deps.home, rest);
    for (const t of targets) appendRunIndexProject(deps.home, "project_shown", t);
    return { ok: true, message: `projeto ${abs} visível de novo no observatório` };
  } catch (e) {
    return { ok: false, message: `falha ao mostrar o projeto: ${String(e)}` };
  }
}
