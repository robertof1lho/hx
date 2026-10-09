// Registro central de runs: todo run do hx (headless, TUI, MCP, eval) grava uma linha de início
// e uma de fim em `$HX_HOME/runs/index.jsonl`. O observatório lê este arquivo para achar runs de
// projetos que não estão na sua configuração; o trace continua em `<projeto>/.ai/runs/<id>/`.
// Só acrescenta, nunca reescreve; uma falha ao gravar avisa no stderr e não derruba o run.
// `hx runs rm` acrescenta uma linha `deleted`: quem lê o índice (aqui e no observatório) pula o run.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { EventLog } from "../kernel/events.ts";

/** Modo do run, deduzido do evento de início. */
const MODE_OF: Record<string, string> = {
  run_start: "workflow",
  agentic_run_start: "agentic",
  session_start: "interactive",
};

export interface RunIndexEntry {
  runId: string;
  projectRoot: string;
  runDir: string;
  mode: string;
  task: string;
  startedAt: string;
  endedAt: string | null;
  outcome: string | null;
  /** Sessão do Claude Code que começou o run (linha `cc_session`, ADR-0040); só quando houver. */
  ccSessionId?: string;
}

const END = new Set(["run_end", "agentic_run_end", "workflow_end", "session_end"]);
const TASK_MAX = 120;

export function runIndexPath(home: string): string {
  return join(home, "runs", "index.jsonl");
}

// Títulos de seção do formato TAREFA (docs/templates/TAREFA.md): não descrevem a tarefa. Os
// cabeçalhos em inglês são o formato atual; os em português ficam para tarefas antigas.
const TAREFA_SECTIONS = new Set([
  "goal",
  "context",
  "scope",
  "criteria",
  "done when",
  "report",
  "objetivo",
  "contexto",
  "escopo",
  "criterios",
  "pronto quando",
  "relatorio",
]);
const fold = (t: string): string => t.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

/** Primeira linha com texto da tarefa, sem `#`; título genérico de seção TAREFA é pulado — o
 *  mesmo critério do observatório. */
function taskLine(raw: unknown): string {
  for (const line of String(raw ?? "").split("\n")) {
    const trimmed = line.trim();
    const t = trimmed.replace(/^#+\s*/, "");
    if (!t) continue;
    if (t !== trimmed && TAREFA_SECTIONS.has(fold(t))) continue;
    return t.slice(0, TASK_MAX);
  }
  return "";
}

export function attachRunIndex(
  log: EventLog,
  opts: { home: string; projectRoot: string },
): () => void {
  const path = runIndexPath(opts.home);
  let started = false;
  let ended = false;
  const append = (rec: Record<string, unknown>): void => {
    try {
      mkdirSync(join(opts.home, "runs"), { recursive: true });
      appendFileSync(path, `${JSON.stringify({ v: 1, ...rec })}\n`, "utf8");
    } catch (e) {
      process.stderr.write(`[run-index] não gravou ${path}: ${String(e)}\n`);
    }
  };
  return log.subscribe((rec) => {
    const kind = String(rec.kind);
    const mode = MODE_OF[kind];
    if (!started && mode) {
      started = true;
      append({
        event: "start",
        runId: log.runId,
        projectRoot: opts.projectRoot,
        runDir: log.runDir,
        mode,
        task: taskLine(rec.task),
        startedAt: new Date().toISOString(),
      });
    } else if (started && !ended && END.has(kind)) {
      ended = true;
      append({
        event: "end",
        runId: log.runId,
        outcome: typeof rec.outcome === "string" ? rec.outcome : null,
        endedAt: new Date().toISOString(),
      });
    }
  });
}

/** Marca o run como apagado no registro (append-only: uma linha `deleted`, nunca reescrita). */
export function appendRunIndexDeleted(home: string, rec: { runId: string; runDir: string }): void {
  mkdirSync(join(home, "runs"), { recursive: true });
  appendFileSync(
    runIndexPath(home),
    `${JSON.stringify({ v: 1, event: "deleted", ...rec, deletedAt: new Date().toISOString() })}\n`,
    "utf8",
  );
}

/**
 * ADR-0040: liga o run à sessão do Claude Code que o começou (append-only; quem não conhece o
 * evento `cc_session` o ignora).
 */
export function appendRunIndexCcSession(
  home: string,
  rec: {
    runId: string;
    runDir: string;
    sessionId: string;
    toolUseId: string | null;
    linkedAt: string;
  },
): void {
  mkdirSync(join(home, "runs"), { recursive: true });
  appendFileSync(
    runIndexPath(home),
    `${JSON.stringify({ v: 1, event: "cc_session", ...rec })}\n`,
    "utf8",
  );
}

/** Estado atual de cada run do registro (sem os apagados), do mais novo para o mais antigo. */
export function readRunIndex(home: string): RunIndexEntry[] {
  const path = runIndexPath(home);
  if (!existsSync(path)) return [];
  const runs = new Map<string, RunIndexEntry>();
  const deleted = new Set<string>();
  const cc = new Map<string, string>();
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim()) continue;
    let r: Record<string, unknown>;
    try {
      r = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue; // linha cortada por uma escrita concorrente: ignora
    }
    const id = typeof r.runId === "string" ? r.runId : "";
    if (!id) continue;
    if (r.event === "start" && typeof r.projectRoot === "string" && typeof r.runDir === "string") {
      runs.set(id, {
        runId: id,
        projectRoot: r.projectRoot,
        runDir: r.runDir,
        mode: String(r.mode ?? ""),
        task: String(r.task ?? ""),
        startedAt: String(r.startedAt ?? ""),
        endedAt: runs.get(id)?.endedAt ?? null,
        outcome: runs.get(id)?.outcome ?? null,
      });
    } else if (r.event === "cc_session" && typeof r.sessionId === "string") {
      cc.set(id, r.sessionId);
    } else if (r.event === "deleted") {
      deleted.add(id);
    } else if (r.event === "end") {
      const cur = runs.get(id);
      if (cur) {
        cur.endedAt = typeof r.endedAt === "string" ? r.endedAt : null;
        cur.outcome = typeof r.outcome === "string" ? r.outcome : null;
      }
    }
  }
  for (const [id, sessionId] of cc) {
    const run = runs.get(id);
    if (run) run.ccSessionId = sessionId;
  }
  return [...runs.values()]
    .filter((r) => !deleted.has(r.runId))
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}
