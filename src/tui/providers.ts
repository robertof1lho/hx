import { existsSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "../config.ts";

export type SessionStatus = "awaiting-input" | "working" | "completed" | "failed" | "paused";

export interface SessionRecord {
  id: string;
  name: string;
  description: string;
  status: SessionStatus;
  startedAt: Date;
  updatedAt: Date;
  agentCount: number;
  events: Record<string, unknown>[];
  spend: SpendSnapshot;
  runDir: string;
}

export interface SpendSnapshot {
  inputTokens: number;
  outputTokens: number;
  tokens: number;
  llmCalls: number;
  usd: number;
}

export interface AgentSnapshot {
  id: string;
  name: string;
  status: "queued" | "working" | "waiting" | "completed" | "failed" | "cancelled";
  model: string | null;
  startedAt: Date | null;
  tokens: number;
  currentTask: string;
}

export interface MetricsOverview {
  sessions: Record<SessionStatus, number>;
  totalSessions: number;
  activeAgents: number;
  inputTokens: number;
  outputTokens: number;
  requests: number;
  costUsd: number;
  errors: number;
  requestsSeries: number[];
  inputSeries: number[];
  outputSeries: number[];
  models: { model: string; requests: number; inputTokens: number; outputTokens: number }[];
}

export interface MetricsProvider {
  readonly name: string;
  getOverview(): Promise<MetricsOverview>;
}

export interface SessionProvider {
  list(): Promise<SessionRecord[]>;
  delete(id: string): Promise<void>;
}

const emptySpend = (): SpendSnapshot => ({
  inputTokens: 0,
  outputTokens: 0,
  tokens: 0,
  llmCalls: 0,
  usd: 0,
});

function records(path: string): Record<string, unknown>[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as Record<string, unknown>];
      } catch {
        return [];
      }
    });
}

function text(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function spendFrom(events: Record<string, unknown>[]): SpendSnapshot {
  return events.reduce<SpendSnapshot>((sum, ev) => {
    if (ev.kind !== "llm_call") return sum;
    const input = Number(ev.inTokens) || 0;
    const output = Number(ev.outTokens) || 0;
    return {
      inputTokens: sum.inputTokens + input,
      outputTokens: sum.outputTokens + output,
      tokens: sum.tokens + input + output,
      llmCalls: sum.llmCalls + 1,
      usd: sum.usd + (Number(ev.usd) || 0),
    };
  }, emptySpend());
}

function statusFor(events: Record<string, unknown>[], hasReport: boolean): SessionStatus {
  const interactiveState = [...events]
    .reverse()
    .find((e) => e.kind === "interactive_session_state");
  if (interactiveState) {
    const state = text(interactiveState.status);
    if (
      state === "awaiting-input" ||
      state === "working" ||
      state === "completed" ||
      state === "failed" ||
      state === "paused"
    ) {
      return state;
    }
  }
  const end = [...events]
    .reverse()
    .find((e) => e.kind === "run_end" || e.kind === "agentic_run_end");
  if (end) return text(end.outcome) === "completed" ? "completed" : "failed";
  if (hasReport) return "completed";
  return events.some((e) => e.kind === "agent_start") ? "working" : "paused";
}

export class LocalSessionProvider implements SessionProvider {
  constructor(private readonly runsDir: string) {}

  async list(): Promise<SessionRecord[]> {
    if (!existsSync(this.runsDir)) return [];
    return readdirSync(this.runsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .flatMap((entry) => {
        const runDir = join(this.runsDir, entry.name);
        const events = records(join(runDir, "events.jsonl"));
        if (!events.length) return [];
        const rootEvent = events.find(
          (event) =>
            (event.kind === "run_start" ||
              event.kind === "agentic_run_start" ||
              event.kind === "interactive_session_start") &&
            typeof event.task === "string" &&
            event.task.trim().length > 0,
        );
        // Diretórios criados por doctor/TUI vazia e atividades internas não são
        // sessões do usuário. Apenas um evento raiz com tarefa torna o run visível.
        if (!rootEvent) return [];
        const stat = statSync(runDir);
        const start = Number(events[0]?.ts)
          ? new Date(Number(events[0]?.ts) * 1000)
          : stat.birthtime;
        const task = text(rootEvent.task);
        const agents = new Set(
          events
            .filter((e) => e.kind === "agent_start")
            .map((e) => text(e.agent))
            .filter(Boolean),
        );
        return [
          {
            id: entry.name,
            name: entry.name,
            description: task || "execução do harness",
            status: statusFor(events, existsSync(join(runDir, "report.json"))),
            startedAt: start,
            updatedAt: stat.mtime,
            agentCount: agents.size,
            events,
            spend: spendFrom(events),
            runDir,
          },
        ];
      })
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
  }

  async delete(id: string): Promise<void> {
    const target = join(this.runsDir, id);
    if (!existsSync(target) || !statSync(target).isDirectory())
      throw new Error("sessão não encontrada");
    rmSync(target, { recursive: true, force: true });
  }
}

export class LocalMetricsProvider implements MetricsProvider {
  readonly name = "runtime local";
  constructor(private readonly sessions: SessionProvider) {}
  async getOverview(): Promise<MetricsOverview> {
    const rows = await this.sessions.list();
    const statuses: Record<SessionStatus, number> = {
      "awaiting-input": 0,
      working: 0,
      completed: 0,
      failed: 0,
      paused: 0,
    };
    const modelMap = new Map<
      string,
      { model: string; requests: number; inputTokens: number; outputTokens: number }
    >();
    const req = Array<number>(12).fill(0);
    const input = Array<number>(12).fill(0);
    const output = Array<number>(12).fill(0);
    let inputTokens = 0;
    let outputTokens = 0;
    let requests = 0;
    let costUsd = 0;
    let errors = 0;
    for (const row of rows) {
      statuses[row.status] += 1;
      costUsd += row.spend.usd;
      if (row.status === "failed") errors += 1;
      for (const event of row.events)
        if (event.kind === "llm_call") {
          const i = Math.min(
            11,
            Math.max(0, Math.floor((Date.now() - Number(event.ts) * 1000) / 3_600_000)),
          );
          const bin = 11 - i;
          const inTokens = Number(event.inTokens) || 0;
          const outTokens = Number(event.outTokens) || 0;
          inputTokens += inTokens;
          outputTokens += outTokens;
          requests += 1;
          req[bin] = (req[bin] ?? 0) + 1;
          input[bin] = (input[bin] ?? 0) + inTokens;
          output[bin] = (output[bin] ?? 0) + outTokens;
          const model = text(event.model) || "desconhecido";
          const current = modelMap.get(model) ?? {
            model,
            requests: 0,
            inputTokens: 0,
            outputTokens: 0,
          };
          current.requests += 1;
          current.inputTokens += inTokens;
          current.outputTokens += outTokens;
          modelMap.set(model, current);
        }
    }
    return {
      sessions: statuses,
      totalSessions: rows.length,
      activeAgents: statuses.working,
      inputTokens,
      outputTokens,
      requests,
      costUsd,
      errors,
      requestsSeries: req,
      inputSeries: input,
      outputSeries: output,
      models: [...modelMap.values()],
    };
  }
}

/** Adapter explícito: limites da assinatura não são expostos pelo runtime local. */
export interface UsageProvider {
  getLimits(): Promise<{ window: "5h" | "7d"; usedPercentage: number; resetAt: Date }[]>;
}
export class UnavailableUsageProvider implements UsageProvider {
  async getLimits() {
    return [];
  }
}
/** Pontos de extensão para integrações remotas, sem vazar suas APIs na UI. */
export class ClaudeMetricsProvider implements MetricsProvider {
  readonly name = "Claude (não configurado)";
  async getOverview(): Promise<MetricsOverview> {
    throw new Error("provider Claude não configurado");
  }
}
export class LangfuseMetricsProvider implements MetricsProvider {
  readonly name = "Langfuse (não configurado)";
  async getOverview(): Promise<MetricsOverview> {
    throw new Error("provider Langfuse não configurado");
  }
}

export function providersFor(cfg: Config) {
  const sessions = new LocalSessionProvider(cfg.runsDir);
  return {
    sessions,
    metrics: new LocalMetricsProvider(sessions),
    usage: new UnavailableUsageProvider(),
  };
}
