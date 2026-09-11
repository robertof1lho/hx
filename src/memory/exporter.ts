import type { EventSubscriber } from "../kernel/events.ts";
import type { MemoryClient } from "./client.ts";

const ALLOWED_KINDS = new Set([
  "workflow_start",
  "workflow_end",
  "phase_done",
  "run_start",
  "run_end",
  "agentic_run_start",
  "agentic_run_end",
  "validation",
  "review",
  "review_inconclusive",
  "review_sem_veredito",
  "escalate_model",
  "correction_loop",
  "budget_stop",
  "budget_warning",
  "agent_max_iterations",
  "subscription_quota_stop",
  "interrupted",
  "llm_error",
  "commit_attempt",
  "commit_done",
  "tool_call",
]);

export class MemoryExporter {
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

  readonly subscriber: EventSubscriber = (record) => {
    const kind = typeof record.kind === "string" ? record.kind : "";
    if (!ALLOWED_KINDS.has(kind) || this.excludeKinds.has(kind)) return;
    void this.client
      .observe({
        project: this.project,
        session: String(record.runId ?? ""),
        kind,
        fields: this.fields(record, kind),
      })
      .catch(() => undefined);
  };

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
