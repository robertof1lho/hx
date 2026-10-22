// Runs ativos do hx: `.ai/runs/<runId>/events.jsonl` de cada worktree de cada projeto, lidos de forma
// incremental. Ativo = sem `run_end`/`agentic_run_end` e com atividade recente (HX_STALE_S).
import { basename } from "node:path";
import { deriveTask, listWorktrees, pausedFromText, type GitRunner } from "../sources/runs.ts";
import { deriveRunName } from "../sources/run-name.ts";
import { deriveStage, type RunStage, statePhaseFromText } from "../sources/stage.ts";
import { createTailer } from "./tail.ts";
import { addUsage, newUsage, rates, touch, type Usage } from "./usage.ts";
import { projectsOf, type SessionFs, type SessionProjects, type Tokens } from "./types.ts";

/** Run sem evento de fim mas parado há mais que isto (processo morto) não conta como ativo. */
export const HX_STALE_S = 1800;

export interface HxRunData {
  runId: string;
  projeto: string;
  worktree: string;
  branch: string | null;
  tarefa: string;
  /** Nome curto do run: último `run_named`; sem ele, o derivado da tarefa (como no RunSummary). */
  name: string;
  unit: string | null;
  cgroup: boolean | null;
  usage: Usage;
  usd: number;
  tokensPorMin: number;
  usdPorMin: number;
  /** Etapa atual (`▶ etapa (agente)`, mesma regra do `RunSummary.stage`); null com o run pausado. */
  stage: RunStage | null;
  /** Fases concluídas (`phase_done`) e o `ok` de cada uma: o mini-trilho do painel. */
  phases: string[];
  phaseOk: boolean[];
  /** `pause.json` com `paused: true` (`hx pause`). */
  paused: boolean;
}

interface RunState {
  tarefa: string;
  /** Texto bruto da tarefa (para o nome derivado) e o último `run_named`. */
  taskRaw: string;
  named: string | null;
  unit: string | null;
  cgroup: boolean | null;
  ended: boolean;
  usd: number;
  usage: Usage;
  phases: string[];
  phaseOk: boolean[];
  /** Entradas da etapa (`stage.ts`), como no `RunEventsState` de runs.ts. */
  phaseNext: string | null;
  agentStart: string | null;
  llmAgent: string | null;
}

function textOrNull(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

function toMs(ts: unknown): number | null {
  if (typeof ts === "number" && Number.isFinite(ts)) return Math.round(ts * 1000);
  if (typeof ts === "string") {
    const ms = Date.parse(ts);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function n(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0;
}

function fresh(): RunState {
  return {
    tarefa: "",
    taskRaw: "",
    named: null,
    unit: null,
    cgroup: null,
    ended: false,
    usd: 0,
    usage: newUsage(),
    phases: [],
    phaseOk: [],
    phaseNext: null,
    agentStart: null,
    llmAgent: null,
  };
}

function applyLine(st: RunState, line: string): void {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return;
  }
  if (typeof raw !== "object" || raw === null) return;
  const e = raw as Record<string, unknown>;
  const ms = toMs(e.ts);
  if (ms !== null) touch(st.usage, ms);
  switch (e.kind) {
    case "run_start":
    case "agentic_run_start":
      if (typeof e.task === "string") {
        st.tarefa = deriveTask(e.task);
        st.taskRaw = e.task;
      }
      break;
    case "run_named":
      if (typeof e.name === "string" && e.name.trim() !== "") st.named = e.name;
      break;
    case "run_end":
    case "agentic_run_end":
      st.ended = true;
      break;
    case "resources_admitted":
      if (typeof e.unit === "string" && e.unit !== "") st.unit = e.unit;
      if (typeof e.cgroup === "boolean") st.cgroup = e.cgroup;
      break;
    case "phase_done":
      if (typeof e.phase === "string") {
        st.phases.push(e.phase);
        st.phaseOk.push(e.ok !== false);
      }
      st.phaseNext = textOrNull(e.next);
      break;
    case "agent_start":
      st.agentStart = textOrNull(e.agent);
      break;
    case "llm_call": {
      const t: Tokens = {
        entrada: n(e.inTokens),
        saida: n(e.outTokens),
        cacheLeitura: n(e.cacheReadTokens ?? e.cacheReadInputTokens),
        cacheCriacao: n(e.cacheCreationTokens ?? e.cacheCreationInputTokens),
      };
      const usd = n(e.usd);
      st.usd += usd;
      st.llmAgent = textOrNull(e.agent);
      addUsage(st.usage, ms, typeof e.model === "string" ? e.model : null, t, usd);
      break;
    }
    default:
      break;
  }
}

export interface HxCollector {
  collect(nowMs: number): HxRunData[];
}

export function createHxCollector(fs: SessionFs, projects: SessionProjects, git: GitRunner): HxCollector {
  const tailer = createTailer(fs);
  const states = new Map<string, RunState>();

  return {
    collect(nowMs) {
      const out: HxRunData[] = [];
      const live = new Set<string>();
      for (const project of projectsOf(projects)) {
        for (const wt of listWorktrees(project.root, git)) {
          const runsDir = `${wt.path}/.ai/runs`;
          for (const runId of fs.listDir(runsDir) ?? []) {
            const file = `${runsDir}/${runId}/events.jsonl`;
            const st = fs.stat(file);
            if (st === null) continue;
            if (nowMs - st.mtimeMs > HX_STALE_S * 1000) continue;
            live.add(file);
            let state = states.get(file);
            if (state === undefined) {
              state = fresh();
              states.set(file, state);
            }
            const res = tailer.read(file);
            if (res === null) continue;
            if (res.reset) {
              state = fresh();
              states.set(file, state);
            }
            for (const line of res.lines) applyLine(state, line);
            const last = state.usage.lastMs;
            if (state.ended || last === null || nowMs - last > HX_STALE_S * 1000) continue;
            const r = rates(state.usage, nowMs);
            // state.json e pause.json são pequenos e mudam sem evento: relidos a cada coleta (cache de 10 s).
            const runDir = `${runsDir}/${runId}`;
            const paused = pausedFromText(fs.readText(`${runDir}/pause.json`));
            const stage = paused
              ? null
              : deriveStage({
                  phaseNext: state.phaseNext,
                  statePhase: statePhaseFromText(fs.readText(`${runDir}/state.json`)),
                  agentStart: state.agentStart,
                  llmAgent: state.llmAgent,
                });
            out.push({
              runId,
              projeto: project.name,
              worktree: basename(wt.path),
              branch: wt.branch,
              tarefa: state.tarefa,
              name: state.named ?? (deriveRunName(state.taskRaw).name || state.tarefa),
              unit: state.unit,
              cgroup: state.cgroup,
              usage: state.usage,
              usd: state.usd,
              tokensPorMin: r.tokensPorMin,
              usdPorMin: r.usdPorMin,
              stage,
              phases: [...state.phases],
              phaseOk: [...state.phaseOk],
              paused,
            });
          }
        }
      }
      for (const f of [...states.keys()]) {
        if (!live.has(f)) {
          states.delete(f);
          tailer.forget(f);
        }
      }
      return out;
    },
  };
}
