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
  ts?: string;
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

function readReport(runDir: string): ReportJson | null {
  const path = join(runDir, "report.json");
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as ReportJson;
  } catch {
    return null;
  }
}

export function readRun(runDir: string): RunSummary {
  const runId = basename(runDir);
  const warnings: string[] = [];
  const events = readEvents(runDir, warnings);

  const runStart = events.find((e) => e.kind === "run_start");
  const runEnd = events.find((e) => e.kind === "run_end");
  const phases = events
    .filter((e): e is RunEvent & { phase: string } => e.kind === "phase_done" && typeof e.phase === "string")
    .map((e) => e.phase);

  const task = typeof runStart?.task === "string" ? deriveTask(runStart.task) : "";
  const startedAt = runStart?.ts ?? null;
  const endedAt = runEnd?.ts ?? null;

  const report = readReport(runDir);
  const outcome = report?.outcome ?? runEnd?.outcome ?? "running";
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
  summaries.sort((a, b) => (b.startedAt ?? "").localeCompare(a.startedAt ?? ""));
  return summaries;
}
