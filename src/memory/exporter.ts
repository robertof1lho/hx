import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { MemoryProfile } from "../config/index.ts";
import type { EventSubscriber } from "../kernel/events.ts";
import { redactForEvent } from "../kernel/redact.ts";
import { type MemoryClient, sessionUuid } from "./client.ts";

/** Campos com texto livre (tarefa, prompt, saída): nunca vão ao ai-memory (M2). */
const FREE_TEXT_KEYS = new Set([
  "task",
  "input",
  "prompt",
  "output",
  "text",
  "content",
  "message",
  "summary",
  "result",
  "args",
  "error",
  "reason",
]);
const MAX_VALUE = 120;

const ALLOWED_KINDS = new Set([
  "run_start",
  "agentic_run_start",
  "workflow_start",
  "phase_done",
  "run_end",
  "agentic_run_end",
  "validation",
  "review",
  "escalate_model",
  "budget_stop",
  "tool_call",
]);

const RUN_END_KINDS = new Set(["run_end", "agentic_run_end"]);
/** Ferramentas cujo `args.path` conta como arquivo tocado no registro da sessão. */
const WRITE_TOOLS = new Set(["write_file", "edit_file"]);
const MAX_FILES = 20;
const MAX_TITLE = 80;

/**
 * Registro pequeno e durável de uma sessão encerrada (Q49.8, requisito do operador de
 * 2026-10-05). Uma linha por run em `<runsDir>/memory-sessions.jsonl`; o hx nunca a reescreve
 * nem apaga. O título é local (fica no disco, como o events.jsonl); a página no ai-memory não o
 * leva (M2: texto livre da tarefa não vai ao ai-memory).
 */
export interface SessionRecord {
  runId: string;
  session: string;
  project: string;
  title: string;
  outcome: string;
  startedAt: string | null;
  endedAt: string | null;
  costUsd: number | null;
  files: string[];
  report: string | null;
  /** Handoff da sessão aceito no fechamento; `null` quando ficou aberto ou não apareceu. */
  handoff: string | null;
}

export const SESSION_RECORDS_FILE = "memory-sessions.jsonl";

/** Lê os registros (linhas inválidas são ignoradas). Arquivo ausente: lista vazia. */
export function readSessionRecords(path: string): SessionRecord[] {
  if (!existsSync(path)) return [];
  const records: SessionRecord[] = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      records.push(JSON.parse(line) as SessionRecord);
    } catch {
      // linha truncada (processo morto no meio da escrita): ignora
    }
  }
  return records;
}

/** Concluir = `completed*` (inclui `completed_unreviewed`); o resto deixa trabalho pendente. */
function concluded(outcome: string): boolean {
  return outcome.startsWith("completed");
}

function isoOf(ts: unknown): string | null {
  return typeof ts === "number" ? new Date(ts * 1000).toISOString() : null;
}

function toolPath(args: unknown): string | undefined {
  if (typeof args !== "string") return undefined;
  // `args` chega cortado (`trim` do loop): o JSON pode não fechar, então regex e não parse.
  const match = /"path"\s*:\s*"([^"]{1,300})"/.exec(args);
  return match?.[1];
}

interface SessionTrack {
  title: string;
  startedAt: string | null;
  files: Set<string>;
}

/** Para onde vai o aviso de falha (SPEC-0013 Q43): em produção, o `EventLog` da run. */
export type FailureSink = (kind: string, fields: Record<string, unknown>) => void;

export class MemoryExporter {
  private sink: FailureSink | undefined;
  private readonly failedRuns = new Set<string>();
  private readonly client: MemoryClient;
  private readonly project: string;
  private readonly captureToolIo: boolean;
  private readonly excludeKinds: Set<string>;
  private readonly recordsPath: string | undefined;
  private readonly closeRetry: { attempts: number; delayMs: number };
  private readonly tracks = new Map<string, SessionTrack>();
  private readonly pending = new Set<Promise<void>>();

  constructor(
    client: MemoryClient,
    opts: {
      project: string;
      captureToolIo: boolean;
      excludeKinds: string[];
      /**
       * SPEC-0013 Q49.3 (ADR-0022 item 1): `lean` corta o `tool_call` na origem (91% das linhas
       * do banco medido vinham de eventos por ferramenta) e força `capture_tool_io = false`.
       */
      profile?: MemoryProfile;
      /** Onde gravar o registro local das sessões; sem ele, só a página no ai-memory. */
      recordsPath?: string;
      /** O `session-end` é processado em fila: quantas vezes procurar o handoff, e o intervalo. */
      closeRetry?: { attempts: number; delayMs: number };
    },
  ) {
    this.client = client;
    this.project = opts.project;
    const lean = opts.profile === "lean";
    this.captureToolIo = lean ? false : opts.captureToolIo;
    this.excludeKinds = new Set([...opts.excludeKinds, ...(lean ? ["tool_call"] : [])]);
    this.recordsPath = opts.recordsPath;
    this.closeRetry = opts.closeRetry ?? { attempts: 5, delayMs: 300 };
  }

  /** Espera exportações e fechamentos em curso (a CLI chama antes de `process.exit`). */
  async waitForPending(): Promise<void> {
    while (this.pending.size > 0) await Promise.allSettled([...this.pending]);
  }

  private track(work: Promise<void>): void {
    this.pending.add(work);
    void work.finally(() => this.pending.delete(work));
  }

  /** Liga o aviso de falha. Sem sink, a falha continua contida (nunca derruba a run). */
  onFailure(sink: FailureSink): void {
    this.sink = sink;
  }

  readonly subscriber: EventSubscriber = (record) => {
    const kind = typeof record.kind === "string" ? record.kind : "";
    const session = String(record.runId ?? "");
    this.remember(session, kind, record);
    if (!ALLOWED_KINDS.has(kind)) return;
    const excluded = this.excludeKinds.has(kind);
    if (excluded && !RUN_END_KINDS.has(kind)) return;
    const observed = excluded
      ? Promise.resolve(true)
      : this.client
          .observe({ project: this.project, session, kind, fields: this.fields(record, kind) })
          .then(
            () => true,
            (error: unknown) => {
              this.reportFailure(session, kind, error);
              return false;
            },
          );
    this.track(
      RUN_END_KINDS.has(kind)
        ? observed.then((ended) => this.close(session, record, ended && !excluded))
        : observed.then(() => undefined),
    );
  };

  /** Guarda o que o registro da sessão precisa (antes do filtro de kinds: vale no `lean`). */
  private remember(session: string, kind: string, record: Record<string, unknown>): void {
    if (kind === "run_start" || kind === "agentic_run_start") {
      const task = typeof record.task === "string" ? record.task : "";
      const firstLine = task.split("\n").find((line) => line.trim() !== "") ?? "";
      this.tracks.set(session, {
        title: redactForEvent(firstLine.trim(), MAX_TITLE),
        startedAt: isoOf(record.ts),
        files: new Set(),
      });
      return;
    }
    if (kind === "tool_call" && WRITE_TOOLS.has(String(record.tool))) {
      const path = toolPath(record.args);
      const files = this.tracks.get(session)?.files;
      if (path && files && files.size < MAX_FILES) files.add(path);
    }
  }

  /**
   * SPEC-0013 Q49: fecha a sessão no fim da run. O `session-end` já foi pelo `observe` do
   * `run_end` (o servidor cria a página-resumo e um handoff aberto). Run concluída aceita o
   * handoff da própria sessão (mudança de estado, não exclusão); `halted_*`/`failed_*` o deixam
   * aberto de propósito. Toda run encerrada deixa um registro pequeno (página fixada no
   * ai-memory e linha local). Cada passo é melhor esforço: falha vira `memory_export_failed`
   * (uma vez por run) e nunca muda o desfecho. Nenhum passo apaga memória (Q49.9).
   */
  private async close(
    session: string,
    record: Record<string, unknown>,
    ended: boolean,
  ): Promise<void> {
    const track = this.tracks.get(session);
    this.tracks.delete(session);
    const outcome = typeof record.outcome === "string" ? record.outcome : "unknown";
    const spend = record.spend as Record<string, unknown> | undefined;
    const cost = spend?.usdEquivalent ?? spend?.usd;
    const runDir = typeof record.runDir === "string" ? record.runDir : null;
    const entry: SessionRecord = {
      runId: session,
      session: sessionUuid(session),
      project: this.project,
      title: track?.title ?? "",
      outcome,
      startedAt: track?.startedAt ?? null,
      endedAt: isoOf(record.ts),
      costUsd: typeof cost === "number" ? cost : null,
      files: [...(track?.files ?? [])],
      report: runDir ? join(runDir, "report.json") : null,
      handoff: null,
    };
    try {
      if (ended) {
        if (concluded(outcome)) entry.handoff = await this.acceptOwnHandoff(session);
        await this.step(session, "session_record", () =>
          this.client.writePage({
            project: this.project,
            path: `hx-sessions/${session}.md`,
            body: sessionPage(entry),
            tags: ["hx-session", outcome],
            pinned: true,
          }),
        );
      }
    } finally {
      this.appendRecord(entry);
    }
  }

  private async acceptOwnHandoff(session: string): Promise<string | null> {
    const uuid = sessionUuid(session);
    const { attempts, delayMs } = this.closeRetry;
    for (let i = 0; i < attempts; i += 1) {
      const rows = await this.step(session, "handoff_list", () =>
        this.client.handoffList({ project: this.project }),
      );
      if (rows === undefined) return null;
      const own = rows.find((row) => row.fromSessionId === uuid && row.state === "open");
      if (own) {
        const ok = await this.step(session, "handoff_accept", async () => {
          await this.client.handoffClaim({ project: this.project, id: own.id });
          return true;
        });
        return ok ? own.id : null;
      }
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, delayMs));
    }
    return null;
  }

  /** Um passo do fechamento: `undefined` em falha (já reportada). */
  private async step<T>(
    session: string,
    kind: string,
    fn: () => Promise<T>,
  ): Promise<T | undefined> {
    try {
      return await fn();
    } catch (error) {
      this.reportFailure(session, kind, error);
      return undefined;
    }
  }

  private appendRecord(entry: SessionRecord): void {
    if (!this.recordsPath) return;
    try {
      mkdirSync(dirname(this.recordsPath), { recursive: true });
      appendFileSync(this.recordsPath, `${JSON.stringify(entry)}\n`, "utf8");
    } catch (error) {
      this.reportFailure(entry.runId, "session_record_local", error);
    }
  }

  // SPEC-0013 Q43: antes era `.catch(() => undefined)` — sob ai-jail sem loopback ou sem o
  // token, nenhuma observação chegava e nada avisava. Um evento por run, não por chamada.
  private reportFailure(session: string, kind: string, error: unknown): void {
    if (this.failedRuns.has(session)) return;
    this.failedRuns.add(session);
    try {
      this.sink?.("memory_export_failed", {
        project: this.project,
        firstKind: kind,
        error: error instanceof Error ? error.message : String(error),
      });
    } catch {
      // o aviso é melhor esforço; nunca propaga para o EventLog
    }
  }

  private fields(record: Record<string, unknown>, kind: string): Record<string, unknown> {
    if (kind === "run_start" || kind === "agentic_run_start") {
      // Só o tamanho da tarefa: o conteúdo é do usuário e não vai por padrão.
      return typeof record.task === "string" ? { taskChars: record.task.length } : {};
    }
    if (kind !== "tool_call") {
      // Escalares curtos e redigidos; texto livre, objetos e listas ficam de fora.
      const fields: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(record)) {
        if (key === "kind" || key === "runId" || FREE_TEXT_KEYS.has(key)) continue;
        if (typeof value === "string") fields[key] = redactForEvent(value, MAX_VALUE);
        else if (typeof value === "number" || typeof value === "boolean") fields[key] = value;
      }
      return fields;
    }
    const resultText = typeof record.result === "string" ? record.result : "";
    // `ERROR`/`BLOCKED` (PROMPTING.md); `ERRO`/`BLOQUEADO` legados (o prefixo `ERRO` cobre `ERROR`).
    const ok = !["ERRO", "BLOCKED", "BLOQUEADO"].some((p) => resultText.startsWith(p));
    const fields: Record<string, unknown> = {
      tool: record.tool,
      ok,
    };
    if (this.captureToolIo) {
      fields.args = record.args;
      fields.result = record.result;
    }
    return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
  }
}

/** Corpo da página `hx-sessions/<runId>.md`: só campos estruturados, sem o texto da tarefa (M2). */
function sessionPage(entry: SessionRecord): string {
  const files = entry.files.length ? entry.files.map((f) => `- \`${f}\``).join("\n") : "- (nenhum)";
  return [
    `# hx run ${entry.runId}`,
    "",
    `- outcome: ${entry.outcome}`,
    `- project: ${entry.project}`,
    `- session: ${entry.session}`,
    `- started: ${entry.startedAt ?? "?"}`,
    `- ended: ${entry.endedAt ?? "?"}`,
    `- cost_usd: ${entry.costUsd ?? "?"}`,
    `- handoff: ${entry.handoff ?? "open"}`,
    `- report: ${entry.report ?? "?"}`,
    "",
    "Files touched:",
    files,
    "",
  ].join("\n");
}
