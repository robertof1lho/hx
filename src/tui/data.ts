// Dados da TUI: lidos direto do disco (config, runs, linha do tempo), sem passar pela API.
import { join } from "node:path";
import { loadConfig } from "../config.ts";
import { listRuns, type RunSummary } from "../sources/runs.ts";
import { readTimeline, type TimelineEvent } from "../sources/timeline.ts";

export interface ProjectData {
  name: string;
  root: string;
  runs: RunSummary[];
}

export interface TuiData {
  projects: ProjectData[];
  warnings: string[];
}

export function loadTuiData(configPath: string): TuiData {
  const config = loadConfig(configPath);
  return {
    projects: config.projects.map((p) => ({ name: p.name, root: p.root, runs: listRuns(p.root) })),
    warnings: config.warnings ?? [],
  };
}

export function loadRunTimeline(projectRoot: string, runId: string): TimelineEvent[] {
  return readTimeline(join(projectRoot, ".ai", "runs", runId));
}

// Janela de `size` linhas que mantém `selected` visível (e o mais centralizada possível).
export function windowStart(selected: number, total: number, size: number): number {
  if (total <= size) return 0;
  const centered = selected - Math.floor(size / 2);
  return Math.max(0, Math.min(centered, total - size));
}

export function truncate(text: string, width: number): string {
  if (width <= 0) return "";
  if (text.length <= width) return text;
  return width === 1 ? "…" : `${text.slice(0, width - 1)}…`;
}
