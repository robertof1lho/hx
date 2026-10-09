// Leitura do trace de um run (`events.jsonl`) para quem orquestra: o `manager` dentro do
// run (tool `run_inspect`) e o orquestrador de fora pelo MCP (`hx_inspect`). Lê só o
// disco, sem LLM, e nunca devolve prompt nem saída do modelo: dos `tool_call` sai o
// alvo (caminho/comando) e a primeira linha do resultado.
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { pausedMsOf, readPause } from "../kernel/pause.ts";
import { type CcSessionBlock, readCcSessionBlock } from "./cc-session.ts";

type Json = Record<string, unknown>;

export type AgentState = "running" | "done" | "max_iterations" | "budget_stop" | "interrupted";

export interface AgentActivity {
  agent: string;
  llmCalls: number;
  toolCalls: number;
  failedToolCalls: number;
  usd: number;
  state: AgentState;
}

export interface ChildActivity {
  via: "delegate" | "spawn_team";
  agent: string;
  path: string;
  task: string;
  state: "running" | "done";
  ok?: boolean;
  reason?: string;
}

export interface ToolFailure {
  seq: number;
  agent: string;
  tool: string;
  target: string;
  result: string;
}

export interface RecentEvent {
  seq: number;
  kind: string;
  agent: string;
  detail: string;
}

export interface RunInspection {
  runId: string;
  events: number;
  outcome: string | null;
  elapsedS: number;
  lastEventAgeS: number;
  /** `hx pause`: o run está congelado agora (`pause.json`). */
  paused: boolean;
  /** Tempo pausado no total (s), a pausa aberta incluída. */
  pausedS: number;
  totals: { llmCalls: number; inTokens: number; outTokens: number; usd: number };
  agents: AgentActivity[];
  children: ChildActivity[];
  failures: ToolFailure[];
  recent: RecentEvent[];
  /** ADR-0040: sessão do Claude Code que começou o run, com o custo dela antes e depois. */
  ccSession?: CcSessionBlock;
}

export interface InspectOptions {
  /** Só este perfil em `failures` e `recent` (agregados e filhos seguem completos). */
  agent?: string;
  /** Quantos eventos recentes (padrão 15, teto 50). */
  last?: number;
  /** Epoch ms de referência para a idade do último evento (testes). */
  now?: number;
  /** `$HX_HOME` dos retratos das sessões do Claude Code; padrão: o global. */
  ccHome?: string;
}

const FAILED = /^(ERROR|BLOCKED|ERRO|BLOQUEADO|ABORTED)\b/;
const STATE_OF: Record<string, AgentState> = {
  agent_start: "running",
  agent_done: "done",
  agent_max_iterations: "max_iterations",
  budget_stop: "budget_stop",
  interrupted: "interrupted",
};
const MAX_FAILURES = 10;

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const round6 = (v: number): number => Math.round(v * 1e6) / 1e6;
const firstLine = (s: string, max = 120): string => {
  const line = s.split("\n", 1)[0] ?? "";
  return line.length <= max ? line : `${line.slice(0, max - 1)}…`;
};

function readEvents(runDir: string): Json[] {
  const p = join(runDir, "events.jsonl");
  if (!existsSync(p)) return [];
  const out: Json[] = [];
  for (const line of readFileSync(p, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as Json);
    } catch {
      // linha parcial: o run ainda está escrevendo
    }
  }
  return out;
}

/** Caminho ou comando de uma chamada, tirado dos args (já aparados e redigidos no evento). */
function targetOf(args: unknown): string {
  if (typeof args !== "string") return "";
  try {
    const a = JSON.parse(args) as Json;
    return firstLine(str(a.path ?? a.command ?? a.pattern ?? a.agent), 80);
  } catch {
    const m = /"(?:path|command)"\s*:\s*"([^"]*)/.exec(args);
    return m?.[1] ? firstLine(m[1], 80) : "";
  }
}

function detailOf(e: Json): string {
  switch (e.kind) {
    case "llm_call":
      return `${str(e.model)} in=${num(e.inTokens)} out=${num(e.outTokens)} usd=${num(e.usd)}`;
    case "tool_call": {
      const target = targetOf(e.args);
      return `${str(e.tool)}${target ? ` ${target}` : ""} → ${firstLine(str(e.result), 100)}`;
    }
    case "child_start":
    case "delegate":
      return `${str(e.agentPath) || str(e.agent)}: ${firstLine(str(e.task), 100)}`;
    case "child_done":
    case "delegate_done":
      return `${str(e.agent)} ok=${String(e.ok)}${e.reason ? ` ${str(e.reason)}` : ""}`;
    case "phase_done":
      return `${str(e.phase)} ok=${String(e.ok)}`;
    case "run_end":
    case "agentic_run_end":
      return `outcome=${str(e.outcome)}`;
    default:
      return firstLine(str(e.reason ?? e.message ?? e.outcome ?? e.limit), 100);
  }
}

export function inspectRun(runDir: string, opts: InspectOptions = {}): RunInspection {
  const events = readEvents(runDir);
  const last = Math.min(Math.max(1, Math.floor(opts.last ?? 15)), 50);
  const agents = new Map<string, AgentActivity>();
  const children: ChildActivity[] = [];
  const bySpan = new Map<string, ChildActivity>();
  const failures: ToolFailure[] = [];
  const totals = { llmCalls: 0, inTokens: 0, outTokens: 0, usd: 0 };
  let outcome: string | null = null;

  const activity = (name: string): AgentActivity => {
    let a = agents.get(name);
    if (!a) {
      a = { agent: name, llmCalls: 0, toolCalls: 0, failedToolCalls: 0, usd: 0, state: "running" };
      agents.set(name, a);
    }
    return a;
  };
  const close = (c: ChildActivity | undefined, e: Json): void => {
    if (!c) return;
    c.state = "done";
    c.ok = e.ok === true;
    if (e.reason) c.reason = str(e.reason);
  };

  for (const e of events) {
    const kind = str(e.kind);
    const agent = str(e.agent);
    const state = STATE_OF[kind];
    if (state && agent) activity(agent).state = state;
    switch (kind) {
      case "llm_call": {
        const a = activity(agent || "(unknown)");
        a.llmCalls += 1;
        a.usd = round6(a.usd + num(e.usd));
        totals.llmCalls += 1;
        totals.inTokens += num(e.inTokens);
        totals.outTokens += num(e.outTokens);
        totals.usd = round6(totals.usd + num(e.usd));
        break;
      }
      case "tool_call": {
        const a = activity(agent || "(unknown)");
        a.toolCalls += 1;
        const result = str(e.result);
        if (FAILED.test(result)) {
          a.failedToolCalls += 1;
          if (!opts.agent || opts.agent === agent)
            failures.push({
              seq: num(e.seq),
              agent,
              tool: str(e.tool),
              target: targetOf(e.args),
              result: firstLine(result),
            });
        }
        break;
      }
      case "child_start": {
        const c: ChildActivity = {
          via: "spawn_team",
          agent,
          path: str(e.agentPath) || agent,
          task: firstLine(str(e.task), 200),
          state: "running",
        };
        children.push(c);
        bySpan.set(str(e.spanId), c);
        break;
      }
      case "child_done":
        close(bySpan.get(str(e.spanId)), e);
        break;
      case "delegate":
        children.push({
          via: "delegate",
          agent,
          path: agent,
          task: firstLine(str(e.task), 200),
          state: "running",
        });
        break;
      case "delegate_done":
        // `delegate` não tem id: fecha o mais antigo aberto do mesmo perfil.
        close(
          children.find((c) => c.via === "delegate" && c.agent === agent && c.state === "running"),
          e,
        );
        break;
      case "run_end":
      case "agentic_run_end":
        outcome = str(e.outcome) || null;
        break;
    }
  }

  const scoped = opts.agent ? events.filter((e) => e.agent === opts.agent) : events;
  const firstTs = num(events[0]?.ts);
  const lastTs = num(events.at(-1)?.ts);
  const pause = readPause(runDir);
  const ccSession = opts.ccHome ? readCcSessionBlock(runDir, opts.ccHome) : null;
  return {
    runId: basename(runDir),
    events: events.length,
    outcome,
    elapsedS: Math.round(lastTs - firstTs),
    lastEventAgeS: events.length
      ? Math.max(0, Math.round((opts.now ?? Date.now()) / 1000 - lastTs))
      : 0,
    paused: pause.paused,
    pausedS: Math.round(pausedMsOf(pause, opts.now ?? Date.now()) / 1000),
    totals,
    agents: [...agents.values()],
    children,
    failures: failures.slice(-MAX_FAILURES),
    recent: scoped.slice(-last).map((e) => ({
      seq: num(e.seq),
      kind: str(e.kind),
      agent: str(e.agent),
      detail: detailOf(e),
    })),
    ...(ccSession ? { ccSession } : {}),
  };
}

/** Texto compacto para o modelo (a tool devolve string; o MCP devolve o objeto). */
export function formatInspection(r: RunInspection): string {
  if (!r.events) return `run ${r.runId}: no events yet`;
  const t = r.totals;
  const lines = [
    `run ${r.runId} · ${r.events} events · elapsed ${r.elapsedS}s · last event ${r.lastEventAgeS}s ago · outcome ${r.outcome ?? "(running)"}`,
    `totals: llm ${t.llmCalls} · in ${t.inTokens} · out ${t.outTokens} · usd ${t.usd}`,
    "agents:",
    ...r.agents.map(
      (a) =>
        `  ${a.agent}: ${a.state} · llm ${a.llmCalls} · tools ${a.toolCalls} (failed ${a.failedToolCalls}) · usd ${a.usd}`,
    ),
  ];
  if (r.children.length) {
    lines.push("children:");
    for (const c of r.children) {
      const end =
        c.state === "done" ? `ok=${String(c.ok)}${c.reason ? ` ${c.reason}` : ""}` : "running";
      lines.push(`  ${c.via} ${c.path}: ${end} · ${c.task}`);
    }
  }
  if (r.failures.length) {
    lines.push("failed tool calls:");
    for (const f of r.failures)
      lines.push(`  #${f.seq} ${f.agent} ${f.tool}${f.target ? ` ${f.target}` : ""} → ${f.result}`);
  }
  lines.push("recent:");
  for (const e of r.recent)
    lines.push(
      `  #${e.seq} ${e.kind}${e.agent ? ` [${e.agent}]` : ""}${e.detail ? ` ${e.detail}` : ""}`,
    );
  return lines.join("\n");
}
