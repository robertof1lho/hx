import type { EventSubscriber } from "../kernel/events.ts";
import type { MemoryClient } from "./client.ts";

const ALLOWED_KINDS = new Set([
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
    if (kind !== "tool_call") {
      const { kind: _kind, runId: _runId, ...fields } = record;
      return fields;
    }
    const resultText = typeof record.result === "string" ? record.result : "";
    const ok = !(resultText.startsWith("ERRO") || resultText.startsWith("BLOQUEADO"));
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
