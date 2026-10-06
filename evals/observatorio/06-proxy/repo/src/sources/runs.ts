// Leitor puro da pasta de um run do hx (.ai/runs/<runId>/).
// Nunca escreve; recebe caminhos por parâmetro (sem caminho fixo da máquina).
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";

export interface RunSummary {
  runId: string;
  task: string;
  outcome: string;
  phases: string[];
  usdEquivalent: number;
  tokens: number;
  cacheHitRate: number;
  elapsedS: number;
  startedAt: string | null;
  endedAt: string | null;
  /** Horário (ISO) do último evento do run; base do estado "parado" nas interfaces. */
  lastEventAt: string | null;
  failureClass: string | null;
  warnings: string[];
}

interface RunSpend {
  usdEquivalent?: number;
  tokens?: number;
  cacheHitRate?: number;
  elapsedS?: number;
}

interface RunEvent {
  kind?: string;
  ts?: number | string;
  task?: string;
  phase?: string;
  outcome?: string;
  spend?: RunSpend;
  failureClass?: string | null;
}

interface ReportJson {
  outcome?: string;
  spend?: RunSpend;
  failureClass?: string | null;
}

const TASK_MAX_LEN = 80;

function deriveTask(raw: string): string {
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const semHash = trimmed.replace(/^#+\s*/, "");
    if (semHash.length === 0) continue;
    return semHash.slice(0, TASK_MAX_LEN);
  }
  return "";
}

function readEvents(runDir: string, warnings: string[]): RunEvent[] {
  const path = join(runDir, "events.jsonl");
  if (!existsSync(path)) return [];
  const raw = readFileSync(path, "utf8");
  const events: RunEvent[] = [];
  const lines = raw.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line === undefined) continue;
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    try {
      events.push(JSON.parse(trimmed) as RunEvent);
    } catch {
      warnings.push(`events.jsonl: linha ${i + 1} inválida, ignorada`);
    }
  }
  return events;
}

function readReport(runDir: string, warnings: string[]): ReportJson | null {
  const path = join(runDir, "report.json");
  if (!existsSync(path)) return null;
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      warnings.push("report.json: conteúdo não é um objeto, ignorado");
      return null;
    }
    return parsed as ReportJson;
  } catch {
    warnings.push("report.json: JSON inválido, ignorado");
    return null;
  }
}

// `ts` real do hx é número (segundos desde a época, com fração); fixtures antigas usam texto ISO.
// Sempre devolve texto ISO 8601 (UTC) ou null.
export function toIso(ts: unknown): string | null {
  let ms: number;
  if (typeof ts === "number") {
    ms = Math.round(ts * 1000);
  } else if (typeof ts === "string") {
    ms = Date.parse(ts);
  } else {
    return null;
  }
  if (!Number.isFinite(ms)) return null;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

// runId começa com AAAAMMDDTHHMMSS (UTC); usado quando não há run_start.
function isoFromRunId(runId: string): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})/.exec(runId);
  if (m === null) return null;
  return toIso(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`);
}

export function readRun(runDir: string): RunSummary {
  const runId = basename(runDir);
  const warnings: string[] = [];
  const hasEvents = existsSync(join(runDir, "events.jsonl"));
  const hasReport = existsSync(join(runDir, "report.json"));
  const events = readEvents(runDir, warnings);

  // Runs --agentic gravam agentic_run_start/agentic_run_end no lugar de run_start/run_end.
  const runStart = events.find((e) => e.kind === "run_start" || e.kind === "agentic_run_start");
  const runEnd = events.find((e) => e.kind === "run_end" || e.kind === "agentic_run_end");
  const phases = events
    .filter((e): e is RunEvent & { phase: string } => e.kind === "phase_done" && typeof e.phase === "string")
    .map((e) => e.phase);

  const task = typeof runStart?.task === "string" ? deriveTask(runStart.task) : "";
  const startedAt = toIso(runStart?.ts);
  const endedAt = toIso(runEnd?.ts);
  const lastEventAt = events.length > 0 ? toIso(events[events.length - 1]?.ts) : null;

  const report = readReport(runDir, warnings);
  let outcome = report?.outcome ?? runEnd?.outcome ?? "running";
  if (!hasEvents && !hasReport) {
    outcome = "empty";
    warnings.push("pasta de run vazia: sem events.jsonl e sem report.json");
  }
  const spend = report?.spend ?? runEnd?.spend;
  const failureClass = report?.failureClass ?? runEnd?.failureClass ?? null;

  return {
    runId,
    task,
    outcome,
    phases,
    usdEquivalent: spend?.usdEquivalent ?? 0,
    tokens: spend?.tokens ?? 0,
    cacheHitRate: spend?.cacheHitRate ?? 0,
    elapsedS: spend?.elapsedS ?? 0,
    startedAt,
    endedAt,
    lastEventAt,
    failureClass,
    warnings,
  };
}

export function listRuns(projectRoot: string): RunSummary[] {
  const runsDir = join(projectRoot, ".ai", "runs");
  if (!existsSync(runsDir)) return [];

  const dirs = readdirSync(runsDir).filter((name) => {
    try {
      return statSync(join(runsDir, name)).isDirectory();
    } catch {
      return false;
    }
  });

  const summaries = dirs.map((name) => readRun(join(runsDir, name)));
  const sortKey = (s: RunSummary): string => s.startedAt ?? isoFromRunId(s.runId) ?? "";
  summaries.sort((a, b) => {
    const byStart = sortKey(b).localeCompare(sortKey(a));
    return byStart !== 0 ? byStart : b.runId.localeCompare(a.runId);
  });
  return summaries;
}
