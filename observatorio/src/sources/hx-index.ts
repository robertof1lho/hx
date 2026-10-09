// Projetos descobertos pelo registro central de runs do hx (`$HX_HOME/runs/index.jsonl`).
// Todo run do hx, headless ou não, grava ali uma linha de início com a raiz do projeto; assim o
// observatório mostra runs de projetos que não estão no observatorio.toml. Só leitura.
import { basename, dirname, join } from "node:path";
import type { ProjectConfig } from "../config.ts";

export function hxRunsIndexPath(env: Record<string, string | undefined>, home: string): string {
  return join(env.HX_HOME || join(home, ".hx"), "runs", "index.jsonl");
}

const inside = (root: string, base: string): boolean => root === base || root.startsWith(`${base}/`);

/**
 * Raízes do índice que ainda existem e não são (nem estão dentro de) um projeto configurado —
 * worktrees de um projeto configurado já aparecem nele. Mais recente primeiro; nome = basename,
 * ou `basename@pai` quando colide (sem `/`, que quebraria a rota da API), ou com sufixo `~n` em último caso.
 */
export function discoveredProjects(
  indexText: string,
  configured: ProjectConfig[],
  exists: (path: string) => boolean,
): ProjectConfig[] {
  const latest = new Map<string, string>();
  // `hx runs rm` acrescenta `deleted`: projeto cujos runs foram todos apagados some da lista.
  const runsOf = new Map<string, Set<string>>();
  const deleted = new Set<string>();
  for (const line of indexText.split("\n")) {
    if (!line.trim()) continue;
    let r: Record<string, unknown>;
    try {
      r = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (r.event === "deleted" && typeof r.runId === "string") {
      deleted.add(r.runId);
      continue;
    }
    if (r.event !== "start" || typeof r.projectRoot !== "string" || !r.projectRoot) continue;
    if (typeof r.runId === "string") {
      const set = runsOf.get(r.projectRoot) ?? new Set<string>();
      set.add(r.runId);
      runsOf.set(r.projectRoot, set);
    }
    const at = typeof r.startedAt === "string" ? r.startedAt : "";
    if ((latest.get(r.projectRoot) ?? "") <= at) latest.set(r.projectRoot, at);
  }
  const names = new Set(configured.map((p) => p.name));
  const out: ProjectConfig[] = [];
  const roots = [...latest.entries()].sort((a, b) => b[1].localeCompare(a[1])).map(([root]) => root);
  const allDeleted = (root: string): boolean => {
    const ids = runsOf.get(root);
    return ids !== undefined && ids.size > 0 && [...ids].every((id) => deleted.has(id));
  };
  for (const root of roots) {
    if (allDeleted(root)) continue;
    if (configured.some((p) => inside(root, p.root)) || !exists(root)) continue;
    let name = basename(root) || root;
    if (names.has(name)) name = `${basename(root)}@${basename(dirname(root))}`;
    for (let n = 2; names.has(name); n++) name = `${basename(root)}~${n}`;
    names.add(name);
    out.push({ name, root });
  }
  return out;
}
