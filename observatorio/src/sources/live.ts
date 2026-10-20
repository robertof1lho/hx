// Runs em andamento de todos os projetos (tela "ao vivo" da TUI, `V`): um item por run vivo ou
// pausado, com o projeto, a chamada ao modelo em voo e a última ferramenta. Puro: leitores injetados.
import { RUN_ABANDONADO_MS } from "../aggregates/alerts.ts";
import type { RunSummary } from "./runs.ts";
import { type InFlight, inFlightOf, type TimelineEvent } from "./timeline.ts";

export interface LiveTool {
  tool: string;
  /** Horário (ISO) do `tool_call`. */
  at: string;
  /** O resultado começou com `ERROR:`/`BLOCKED:`. */
  error: boolean;
}

export interface LiveRun extends RunSummary {
  project: string;
  /** Chamada ao modelo aberta (`llm_start` sem resposta); null pausado ou sem chamada. */
  inFlight: InFlight | null;
  /** Último `tool_call` do run; null sem nenhum. */
  lastTool: LiveTool | null;
}

export interface LiveSources {
  projects: { name: string }[];
  /** Resumos dos runs de um projeto (o `listRuns` com o cache da API). */
  runs: (project: string) => RunSummary[];
  /** Linha do tempo do run (null quando a pasta sumiu entre a listagem e a leitura). */
  timeline: (project: string, run: RunSummary) => TimelineEvent[] | null;
  now: number;
}

/**
 * Vivo = `outcome` "running" (inclui o pausado por `hx pause`). Run mudo há mais de um dia sem
 * `run_end` e sem pausa é processo morto (o mesmo corte do alerta `run_abandonado`): fica de fora.
 * Ordem: início mais recente primeiro (os cards não trocam de lugar a cada evento).
 */
export function liveRuns(src: LiveSources): LiveRun[] {
  const out: LiveRun[] = [];
  for (const p of src.projects) {
    for (const r of src.runs(p.name)) {
      if (r.outcome !== "running") continue;
      const last = r.lastEventAt === null ? Number.NaN : Date.parse(r.lastEventAt);
      if (!r.paused && Number.isFinite(last) && src.now - last > RUN_ABANDONADO_MS) continue;
      const tl = src.timeline(p.name, r) ?? [];
      out.push({ ...r, project: p.name, inFlight: inFlightOf(r, tl), lastTool: lastToolOf(tl) });
    }
  }
  const key = (r: LiveRun): string => r.startedAt ?? r.runId;
  out.sort((a, b) => key(b).localeCompare(key(a)) || a.project.localeCompare(b.project));
  return out;
}

function lastToolOf(tl: TimelineEvent[]): LiveTool | null {
  for (let i = tl.length - 1; i >= 0; i--) {
    const e = tl[i];
    if (e?.kind === "tool_call" && e.tool !== undefined && e.tool !== "") {
      return { tool: e.tool, at: e.ts, error: e.isError === true };
    }
  }
  return null;
}
