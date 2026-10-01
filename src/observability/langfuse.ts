// paridade: reference/harness/observability/langfuse.py
// Exportador Langfuse: assinante do EventLog que espelha run/llm_call/run_end.
// Casa tanto o caminho determinístico (run_start/run_end) quanto o agêntico
// (agentic_run_start/agentic_run_end, ADR-0006) — mesmos campos (task/outcome/
// spend), nomes de evento diferentes. A sessão interativa (openSession) ainda não
// tem um evento de fechamento equivalente; fica de fora por ora.
// Os SDKs só são importados em fromConfig() — com [observability] desligado
// (padrão), este módulo nunca toca os pacotes Langfuse/OTEL e o núcleo continua
// sem dependência de runtime.
//
// Contrato: API v4/v5 do SDK, baseada em OpenTelemetry — @langfuse/tracing
// (startObservation) + @langfuse/otel (LangfuseSpanProcessor) registrados num
// NodeTracerProvider (@opentelemetry/sdk-trace-node). Cada trace/observation
// precisa de .end() explícito (diferente da API v3, que só tinha .update()).
//
// Correlação com o shim: o trace raiz nasce com traceId = langfuseTraceId(runId),
// o mesmo valor que o LLMClient manda em `X-Langfuse-Trace-Id`.
import { createHash } from "node:crypto";
import type { Config } from "../config.ts";
import type { EventSubscriber } from "../kernel/events.ts";
import { langfuseTraceId } from "../kernel/llm.ts";

export interface LangfuseObservationAttributes {
  input?: unknown;
  output?: unknown;
  metadata?: unknown;
}

export interface LangfuseGenerationAttributes extends LangfuseObservationAttributes {
  model?: string;
  usageDetails?: Record<string, number>;
  level?: "DEFAULT" | "DEBUG" | "WARNING" | "ERROR";
  statusMessage?: string;
}

export interface LangfuseObservation {
  startObservation(
    name: string,
    attributes?: LangfuseGenerationAttributes,
    options?: { asType?: "generation" },
  ): LangfuseObservation;
  update(a: { output?: unknown; metadata?: unknown }): void;
  /** I/O do trace. Necessário porque a raiz tem pai sintético e não o herda. */
  setTraceIO?(a: { input?: unknown; output?: unknown }): void;
  otelSpan?: { setAttribute(key: string, value: string): unknown };
  end(): void;
}

/** Subconjunto de `StartObservationOpts` do SDK usado para fixar o traceId. */
export interface LangfuseRootOptions {
  parentSpanContext?: { traceId: string; spanId: string; traceFlags: number };
}

export interface LangfuseClient {
  startObservation(
    name: string,
    attributes?: LangfuseObservationAttributes,
    options?: LangfuseRootOptions,
  ): LangfuseObservation;
  forceFlush(): void | Promise<void>;
}

const num = (v: unknown): number => (typeof v === "number" ? v : 0);

interface ToolCallRecord {
  id?: unknown;
  name?: unknown;
  arguments?: unknown;
}

/** Resposta do modelo como mensagem de chat (com tool_calls), para o dashboard. */
function assistantOutput(rec: Record<string, unknown>): unknown[] {
  const message: Record<string, unknown> = {
    role: "assistant",
    content: typeof rec.output === "string" ? rec.output : null,
  };
  if (Array.isArray(rec.toolCallDetails) && rec.toolCallDetails.length > 0) {
    message.tool_calls = rec.toolCallDetails.map((call: ToolCallRecord) => ({
      id: String(call.id ?? ""),
      type: "function",
      function: { name: String(call.name ?? ""), arguments: String(call.arguments ?? "") },
    }));
  }
  return [message];
}

/** Contexto-pai sintético que só serve para fixar o traceId do trace raiz. */
function rootOptions(runId: string): LangfuseRootOptions {
  const spanId = createHash("sha256").update(`span:${runId}`).digest("hex").slice(0, 16);
  return { parentSpanContext: { traceId: langfuseTraceId(runId), spanId, traceFlags: 1 } };
}

export class LangfuseExporter {
  private readonly client: LangfuseClient;
  private readonly runName: string;
  private readonly traces = new Map<string, LangfuseObservation>();
  private readonly recordedErrors = new Set<string>();
  private pendingFlushes: Promise<void>[] = [];

  constructor(client: LangfuseClient, runName = "hx") {
    this.client = client;
    this.runName = runName;
  }

  /** Aguarda todas as operações de flush em andamento antes de retornar */
  async waitForPending(): Promise<void> {
    await Promise.allSettled(this.pendingFlushes);
    this.pendingFlushes = [];
  }

  readonly subscriber: EventSubscriber = (rec) => {
    const kind = rec.kind;
    const runId = String(rec.runId ?? "");
    if (kind === "run_start" || kind === "agentic_run_start") {
      const trace = this.client.startObservation(
        this.runName,
        { input: rec.task, metadata: { runId } },
        rootOptions(runId),
      );
      // Com pai sintético o Langfuse não promove nome/I/O da raiz ao trace —
      // validado contra o Langfuse 4.36 local: chegavam vazios.
      trace.otelSpan?.setAttribute("langfuse.trace.name", this.runName);
      trace.setTraceIO?.({ input: rec.task });
      this.traces.set(runId, trace);
    } else if (kind === "llm_call") {
      const trace = this.traces.get(runId);
      if (!trace) return;
      const generation = trace.startObservation(
        `${String(rec.agent)}#${String(rec.iteration)}`,
        {
          model: String(rec.model ?? ""),
          input: rec.input,
          output: assistantOutput(rec),
          usageDetails: { input: num(rec.inTokens), output: num(rec.outTokens) },
          metadata: { usdEstimado: num(rec.usd) },
        },
        { asType: "generation" },
      );
      generation.end();
    } else if (kind === "llm_error") {
      const trace = this.traces.get(runId);
      if (!trace || this.recordedErrors.has(runId)) return;
      this.recordedErrors.add(runId);
      const generation = trace.startObservation(
        `${String(rec.agent ?? "llm")}#${String(rec.iteration ?? "error")}`,
        {
          model: String(rec.model ?? ""),
          input: rec.input,
          output: { error: rec.message },
          usageDetails: { input: 0, output: 0 },
          metadata: { error: true, usdEstimado: 0 },
          level: "ERROR",
          statusMessage: String(rec.message ?? "erro na chamada ao LLM"),
        },
        { asType: "generation" },
      );
      generation.end();
    } else if (kind === "run_end" || kind === "agentic_run_end") {
      const trace = this.traces.get(runId);
      if (trace) {
        trace.update({ output: rec.outcome, metadata: rec.spend });
        trace.setTraceIO?.({ output: rec.outcome });
        trace.end();
      }
      this.traces.delete(runId);
      this.recordedErrors.delete(runId);
      const flushPromise = Promise.resolve(this.client.forceFlush()).catch((err) => {
        console.error(
          "[observability] Langfuse forceFlush falhou:",
          err instanceof Error ? err.message : String(err),
        );
      });
      this.pendingFlushes.push(flushPromise);
    }
  };

  static async fromConfig(cfg: Config): Promise<LangfuseExporter> {
    const obs = cfg.observability;
    let otelMod: typeof import("@langfuse/otel");
    let traceNodeMod: typeof import("@opentelemetry/sdk-trace-node");
    let tracingMod: typeof import("@langfuse/tracing");
    try {
      [otelMod, traceNodeMod, tracingMod] = await Promise.all([
        import("@langfuse/otel"),
        import("@opentelemetry/sdk-trace-node"),
        import("@langfuse/tracing"),
      ]);
    } catch {
      throw new Error(
        "[observability] pacotes Langfuse OTEL não instalados — rode: bun add --optional @langfuse/otel @langfuse/tracing @opentelemetry/sdk-trace-node",
      );
    }
    const processor = new otelMod.LangfuseSpanProcessor({
      baseUrl: process.env[obs.hostEnv] ?? "",
      publicKey: process.env[obs.publicKeyEnv] ?? "",
      secretKey: process.env[obs.secretKeyEnv] ?? "",
    });
    new traceNodeMod.NodeTracerProvider({ spanProcessors: [processor] }).register();
    const client: LangfuseClient = {
      startObservation:
        tracingMod.startObservation as unknown as LangfuseClient["startObservation"],
      forceFlush: () => processor.forceFlush(),
    };
    return new LangfuseExporter(client);
  }
}
