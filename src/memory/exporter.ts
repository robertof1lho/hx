import type { EventSubscriber } from "../kernel/events.ts";
import { redactForEvent } from "../kernel/redact.ts";
import type { MemoryClient } from "./client.ts";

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

/** Para onde vai o aviso de falha (SPEC-0013 Q43): em produção, o `EventLog` da run. */
export type FailureSink = (kind: string, fields: Record<string, unknown>) => void;

export class MemoryExporter {
  private sink: FailureSink | undefined;
  private readonly failedRuns = new Set<string>();
  private readonly client: MemoryClient;
  private readonly project: string;
  private readonly captureToolIo: boolean;
  private readonly excludeKinds: Set<string>;

  constructor(
    client: MemoryClient,
    opts: { project: string; captureToolIo: boolean; excludeKinds: string[] },
  ) {
    this.client = client;
    this.project = opts.project;
    this.captureToolIo = opts.captureToolIo;
    this.excludeKinds = new Set(opts.excludeKinds);
  }

  /** Liga o aviso de falha. Sem sink, a falha continua contida (nunca derruba a run). */
  onFailure(sink: FailureSink): void {
    this.sink = sink;
  }

  readonly subscriber: EventSubscriber = (record) => {
    const kind = typeof record.kind === "string" ? record.kind : "";
    if (!ALLOWED_KINDS.has(kind) || this.excludeKinds.has(kind)) return;
    const session = String(record.runId ?? "");
    void this.client
      .observe({ project: this.project, session, kind, fields: this.fields(record, kind) })
      .catch((error: unknown) => this.reportFailure(session, kind, error));
  };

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
