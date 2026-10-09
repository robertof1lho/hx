// Projetos descobertos pelo registro central de runs do hx (`$HX_HOME/runs/index.jsonl`).
// Todo run do hx, headless ou não, grava ali uma linha de início com a raiz do projeto; assim o
// observatório mostra runs de projetos que não estão no observatorio.toml. Só leitura.
// Projetos esquecidos (`hx projects rm`, ADR-0039 do hx) saem da lista: a linha `project_forgotten`
// do registro e a lista de ocultos (`$HX_HOME/observatorio/ocultos.json`), que cobre também os
// configurados. paridade: src/observability/run-index.ts e project-admin.ts do hx (mesmas regras).
import { basename, dirname, join } from "node:path";
import type { ProjectConfig } from "../config.ts";

export function hxRunsIndexPath(env: Record<string, string | undefined>, home: string): string {
  return join(env.HX_HOME || join(home, ".hx"), "runs", "index.jsonl");
}

/** Lista de ocultos que o `hx projects rm` grava e o `hx projects show` limpa. */
export function hiddenListPath(env: Record<string, string | undefined>, home: string): string {
  return join(env.HX_HOME || join(home, ".hx"), "observatorio", "ocultos.json");
}

/** Raiz oculta; `at` (ISO) deixa um run mais novo trazer de volta um projeto descoberto. */
export interface HiddenEntry {
  root: string;
  at: string;
}

export function parseHidden(text: string): HiddenEntry[] {
  try {
    const raw = JSON.parse(text) as { projects?: unknown };
    if (!Array.isArray(raw.projects)) return [];
    const out: HiddenEntry[] = [];
    for (const p of raw.projects as unknown[]) {
      if (typeof p !== "object" || p === null) continue;
      const { root, at } = p as Record<string, unknown>;
      if (typeof root === "string" && root) out.push({ root, at: typeof at === "string" ? at : "" });
    }
    return out;
  } catch {
    return [];
  }
}

const inside = (root: string, base: string): boolean => root === base || root.startsWith(`${base}/`);

export interface ProjectsView {
  visible: ProjectConfig[];
  hidden: ProjectConfig[];
}

/**
 * Configurados (menos os da lista de ocultos) mais as raízes do índice que ainda existem e não são
 * (nem estão dentro de) um projeto configurado — worktrees de um configurado já aparecem nele.
 * Descoberto some quando esquecido (`project_forgotten` sem `start`/`project_shown` de dentro dele
 * depois) ou oculto sem run mais novo que o ocultamento. Mais recente primeiro; nome = basename, ou
 * `basename@pai` quando colide (sem `/`, que quebraria a rota da API), ou com sufixo `~n` em último
 * caso — calculado sobre visíveis e ocultos juntos, para o nome não mudar ao mostrar de novo.
 */
export function discoverProjects(
  indexText: string,
  configured: ProjectConfig[],
  exists: (path: string) => boolean,
  hiddenList: HiddenEntry[] = [],
): ProjectsView {
  const latest = new Map<string, string>();
  // `hx runs rm` acrescenta `deleted`: projeto cujos runs foram todos apagados some da lista.
  const runsOf = new Map<string, Set<string>>();
  const deleted = new Set<string>();
  const forgotten = new Set<string>();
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
    if (typeof r.projectRoot !== "string" || !r.projectRoot) continue;
    if (r.event === "project_forgotten") {
      forgotten.add(r.projectRoot);
      continue;
    }
    if (r.event === "project_shown") {
      forgotten.delete(r.projectRoot);
      continue;
    }
    if (r.event !== "start") continue;
    for (const f of forgotten) if (inside(r.projectRoot, f)) forgotten.delete(f);
    if (typeof r.runId === "string") {
      const set = runsOf.get(r.projectRoot) ?? new Set<string>();
      set.add(r.runId);
      runsOf.set(r.projectRoot, set);
    }
    const at = typeof r.startedAt === "string" ? r.startedAt : "";
    if ((latest.get(r.projectRoot) ?? "") <= at) latest.set(r.projectRoot, at);
  }
  const hiddenRoots = new Set(hiddenList.map((h) => h.root));
  const visible: ProjectConfig[] = configured.filter((p) => !hiddenRoots.has(p.root));
  const hidden: ProjectConfig[] = configured.filter((p) => hiddenRoots.has(p.root));
  const names = new Set(configured.map((p) => p.name));
  const roots = [...latest.entries()].sort((a, b) => b[1].localeCompare(a[1])).map(([root]) => root);
  const allDeleted = (root: string): boolean => {
    const ids = runsOf.get(root);
    return ids !== undefined && ids.size > 0 && [...ids].every((id) => deleted.has(id));
  };
  const isHidden = (root: string): boolean =>
    [...forgotten].some((f) => inside(root, f)) ||
    hiddenList.some((h) => inside(root, h.root) && (latest.get(root) ?? "") <= h.at);
  for (const root of roots) {
    if (allDeleted(root)) continue;
    if (configured.some((p) => inside(root, p.root)) || !exists(root)) continue;
    let name = basename(root) || root;
    if (names.has(name)) name = `${basename(root)}@${basename(dirname(root))}`;
    for (let n = 2; names.has(name); n++) name = `${basename(root)}~${n}`;
    names.add(name);
    (isHidden(root) ? hidden : visible).push({ name, root });
  }
  return { visible, hidden };
}

/** Só os descobertos visíveis (sem os configurados). */
export function discoveredProjects(
  indexText: string,
  configured: ProjectConfig[],
  exists: (path: string) => boolean,
  hiddenList: HiddenEntry[] = [],
): ProjectConfig[] {
  return discoverProjects(indexText, configured, exists, hiddenList).visible.filter((p) => !configured.includes(p));
}
