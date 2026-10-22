// Registro central de runs: todo run do hx (headless, TUI, MCP, eval) grava uma linha de início
// e uma de fim em `$HX_HOME/runs/index.jsonl`. O observatório lê este arquivo para achar runs de
// projetos que não estão na sua configuração; o trace continua em `<projeto>/.ai/runs/<id>/`.
// Só acrescenta, nunca reescreve; uma falha ao gravar avisa no stderr e não derruba o run.
// `hx runs rm` acrescenta uma linha `deleted`: quem lê o índice (aqui e no observatório) pula o run.
// `hx projects rm` acrescenta `project_forgotten` (o projeto e o que está dentro dele somem de quem
// lista); um `start` mais novo de dentro dele, ou `project_shown` (`hx projects show`), o traz de volta.
// `run_named` do run (e `hx runs rename`) acrescenta `named`: o último nome de cada run vale.
// O `start` grava o pid do hx: um run sem `end` cujo pid morreu (OOM, SIGKILL) é fechado com
// `halted_killed` pelo próximo run que começa (`reapDeadRuns`), em vez de ficar "em curso".
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { EventLog } from "../kernel/events.ts";
import { pidAlive } from "../kernel/resources.ts";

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
  /** Nome curto do run (última linha `named`); ausente em run de antes dos nomes. */
  name?: string;
  nameSource?: string;
  /** Pid do processo do hx que gravou o `start`; ausente em run de antes do registro do pid. */
  pid?: number;
}

/** Desfecho gravado no registro para um run cujo processo morreu sem fechar (OOM, SIGKILL). */
export const KILLED_OUTCOME = "halted_killed";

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
      try {
        reapDeadRuns(opts.home);
      } catch (e) {
        process.stderr.write(`[run-index] não fechou runs mortos: ${String(e)}\n`);
      }
      append({
        event: "start",
        runId: log.runId,
        projectRoot: opts.projectRoot,
        runDir: log.runDir,
        mode,
        task: taskLine(rec.task),
        startedAt: new Date().toISOString(),
        pid: process.pid,
      });
    } else if (started && kind === "run_named" && typeof rec.name === "string") {
      append({
        event: "named",
        runId: log.runId,
        name: rec.name,
        source: typeof rec.source === "string" ? rec.source : "text",
        at: new Date().toISOString(),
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

/** Nome dado ao run de fora dele (`hx runs rename`), append-only como o resto do registro. */
export function appendRunIndexNamed(
  home: string,
  rec: { runId: string; name: string; source: string },
): void {
  mkdirSync(join(home, "runs"), { recursive: true });
  appendFileSync(
    runIndexPath(home),
    `${JSON.stringify({ v: 1, event: "named", ...rec, at: new Date().toISOString() })}\n`,
    "utf8",
  );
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

/** Evento de projeto no registro (append-only): esquecer (`hx projects rm`) ou mostrar de novo. */
export function appendRunIndexProject(
  home: string,
  event: "project_forgotten" | "project_shown",
  projectRoot: string,
): void {
  mkdirSync(join(home, "runs"), { recursive: true });
  appendFileSync(
    runIndexPath(home),
    `${JSON.stringify({ v: 1, event, projectRoot, at: new Date().toISOString() })}\n`,
    "utf8",
  );
}

/** `root` é a raiz `base` ou está dentro dela (worktree em `.claude/worktrees/`, por exemplo). */
export function insideRoot(root: string, base: string): boolean {
  return root === base || root.startsWith(base.endsWith("/") ? base : `${base}/`);
}

/**
 * Estado atual de cada run do registro (sem os apagados), do mais novo para o mais antigo. Runs de
 * projeto esquecido (`project_forgotten` sem `start`/`project_shown` depois) ficam de fora, salvo
 * `includeForgotten` — para quem só quer localizar a pasta de um run.
 */
export function readRunIndex(
  home: string,
  opts: { includeForgotten?: boolean } = {},
): RunIndexEntry[] {
  const path = runIndexPath(home);
  if (!existsSync(path)) return [];
  const runs = new Map<string, RunIndexEntry>();
  const deleted = new Set<string>();
  const cc = new Map<string, string>();
  const names = new Map<string, { name: string; source: string }>();
  const forgotten = new Set<string>();
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim()) continue;
    let r: Record<string, unknown>;
    try {
      r = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue; // linha cortada por uma escrita concorrente: ignora
    }
    if (typeof r.projectRoot === "string" && r.projectRoot) {
      const root = r.projectRoot;
      if (r.event === "project_forgotten") forgotten.add(root);
      else if (r.event === "project_shown") forgotten.delete(root);
      else if (r.event === "start")
        for (const f of forgotten) if (insideRoot(root, f)) forgotten.delete(f);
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
        ...(typeof r.pid === "number" ? { pid: r.pid } : {}),
      });
    } else if (r.event === "cc_session" && typeof r.sessionId === "string") {
      cc.set(id, r.sessionId);
    } else if (r.event === "named" && typeof r.name === "string" && r.name.trim()) {
      names.set(id, { name: r.name, source: typeof r.source === "string" ? r.source : "text" });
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
  for (const [id, n] of names) {
    const run = runs.get(id);
    if (run) {
      run.name = n.name;
      run.nameSource = n.source;
    }
  }
  const hidden = (r: RunIndexEntry): boolean =>
    !opts.includeForgotten && [...forgotten].some((f) => insideRoot(r.projectRoot, f));
  return [...runs.values()]
    .filter((r) => !deleted.has(r.runId) && !hidden(r))
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

/**
 * Runs do registro que nunca fecharam e cujo processo morreu: `start` sem `end`, com pid gravado
 * e `isAlive(pid)` falso. Run sem pid (gravado antes do pid) fica de fora: não há como saber.
 */
export function deadOpenRuns(
  entries: RunIndexEntry[],
  isAlive: (pid: number) => boolean,
): RunIndexEntry[] {
  return entries.filter((r) => r.endedAt === null && r.pid !== undefined && !isAlive(r.pid));
}

/**
 * Fecha no registro (append-only: uma linha `end` por run) os runs de `deadOpenRuns`, com
 * `outcome: "halted_killed"` e `reason: "process died"`. Devolve os runIds fechados.
 */
export function reapDeadRuns(home: string, isAlive: (pid: number) => boolean = pidAlive): string[] {
  const dead = deadOpenRuns(readRunIndex(home, { includeForgotten: true }), isAlive);
  if (!dead.length) return [];
  const endedAt = new Date().toISOString();
  const lines = dead.map((r) =>
    JSON.stringify({
      v: 1,
      event: "end",
      runId: r.runId,
      outcome: KILLED_OUTCOME,
      reason: "process died",
      pid: r.pid,
      endedAt,
    }),
  );
  appendFileSync(runIndexPath(home), `${lines.join("\n")}\n`, "utf8");
  return dead.map((r) => r.runId);
}
