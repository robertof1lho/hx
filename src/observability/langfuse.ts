// paridade: reference/harness/observability/langfuse.py
// Exportador Langfuse: assinante do EventLog que espelha run/llm_call/run_end.
// Casa tanto o caminho determinístico (run_start/run_end) quanto o agêntico
// (agentic_run_start/agentic_run_end, ADR-0006) — mesmos campos (task/outcome/
// spend), nomes de evento diferentes. A sessão interativa (openSession) ainda não
// tem um evento de fechamento equivalente; fica de fora por ora.
// O SDK só é importado em fromConfig() — com [observability] desligado (padrão),
// este módulo nunca toca `langfuse` e o núcleo continua sem dependência de runtime.
//
// Nunca testado contra um Langfuse real neste ambiente. Contrato assumido: API v2
// do SDK — client.trace(...).generation(...), trace.update(...), client.flush().
import type { Config } from "../config.ts";
import type { EventSubscriber } from "../kernel/events.ts";

export interface LangfuseTrace {
  generation(a: {
    name: string;
    model: string;
    input?: unknown;
    output?: unknown;
    usage: { input: number; output: number };
    metadata?: unknown;
  }): void;
  update(a: { output?: unknown; metadata?: unknown }): void;
}

export interface LangfuseClient {
  trace(a: { id?: string; name: string; input?: unknown; metadata?: unknown }): LangfuseTrace;
  flush(): void | Promise<void>;
  flushAsync?(): Promise<void>; // SDK v3 has this async variant
}

const num = (v: unknown): number => (typeof v === "number" ? v : 0);

export class LangfuseExporter {
  private readonly client: LangfuseClient;
  private readonly runName: string;
  private readonly traces = new Map<string, LangfuseTrace>();
  private readonly recordedErrors = new Set<string>();
  private pendingFlushes: Promise<void>[] = [];

  constructor(client: LangfuseClient, runName = "hx") {
    this.client = client;
    this.runName = runName;
  }

  /** Aguarda todas as operações de flush em andamento antes de retornar */
  async waitForPending(): Promise<void> {
    if (this.pendingFlushes.length === 0) {
      console.error("[LangfuseExporter] waitForPending: nenhum flush pendente");
      return;
    }
    console.error(
      `[LangfuseExporter] waitForPending: aguardando ${this.pendingFlushes.length} flushes...`,
    );
    const results = await Promise.allSettled(this.pendingFlushes);
    console.error(
      `[LangfuseExporter] waitForPending: ${results.filter((r) => r.status === "fulfilled").length}/${results.length} flushes completados`,
    );
    this.pendingFlushes = []; // Clear for next run
  }

  readonly subscriber: EventSubscriber = (rec) => {
    const kind = rec.kind;
    const runId = String(rec.runId ?? "");
    if (kind === "run_start" || kind === "agentic_run_start") {
      console.error(`[LangfuseExporter] run_start for runId=${runId}, task=${rec.task}`);
      const trace = this.client.trace({ id: runId, name: this.runName, input: rec.task, metadata: { runId } });
      this.traces.set(runId, trace);
      console.error(`[LangfuseExporter] trace created for runId=${runId}`);
    } else if (kind === "llm_call") {
      const trace = this.traces.get(runId);
      if (!trace) {
        console.error(`[LangfuseExporter] llm_call for unknown runId=${runId}, skipping`);
        return;
      }
      console.error(
        `[LangfuseExporter] llm_call for runId=${runId}, agent=${rec.agent}, iteration=${rec.iteration}`,
      );
      trace.generation({
        name: `${String(rec.agent)}#${String(rec.iteration)}`,
        model: String(rec.model ?? ""),
        input: rec.input,
        output: rec.output,
        usage: { input: num(rec.inTokens), output: num(rec.outTokens) },
        metadata: { usdEstimado: num(rec.usd) },
      });
    } else if (kind === "llm_error") {
      const trace = this.traces.get(runId);
      if (!trace || this.recordedErrors.has(runId)) return;
      this.recordedErrors.add(runId);
      trace.generation({
        name: `${String(rec.agent ?? "llm")}#${String(rec.iteration ?? "error")}`,
        model: String(rec.model ?? ""),
        input: rec.input,
        output: { error: rec.message },
        usage: { input: 0, output: 0 },
        metadata: { error: true, usdEstimado: 0 },
      });
    } else if (kind === "run_end" || kind === "agentic_run_end") {
      const trace = this.traces.get(runId);
      console.error(`[LangfuseExporter] run_end event for runId=${runId}, has trace=${!!trace}`);
      if (trace) {
        trace.update({ output: rec.outcome, metadata: rec.spend });
        console.error(`[LangfuseExporter] trace updated with outcome=${rec.outcome}`);
      }
      this.traces.delete(runId);
      this.recordedErrors.delete(runId);
      // Flush events — use flushAsync() if available (SDK v3+), otherwise flush()
      console.error("[LangfuseExporter] calling flush...");
      const clientWithFlushAsync = this.client as LangfuseClient & { flushAsync?(): Promise<void> };
      const flushFn = clientWithFlushAsync.flushAsync ?? this.client.flush;
      console.error(`[LangfuseExporter] flush function available: ${flushFn.name}`);
      const flushPromise = Promise.resolve(flushFn.call(this.client))
        .then((result) => {
          console.error("[LangfuseExporter] flush succeeded, result:", result);
        })
        .catch((err) => {
          console.error(
            "[LangfuseExporter] flush error:",
            err instanceof Error ? err.message : String(err),
          );
        });
      this.pendingFlushes.push(flushPromise);
    }
  };

  static async fromConfig(cfg: Config): Promise<LangfuseExporter> {
    const obs = cfg.observability;
    console.error("[LangfuseExporter.fromConfig] initializing with:", {
      enabled: obs.enabled,
      provider: obs.provider,
      hostEnv: obs.hostEnv,
      hostValue: process.env[obs.hostEnv] ? "SET" : "MISSING",
      publicKeyEnv: obs.publicKeyEnv,
      publicKeyValue: process.env[obs.publicKeyEnv] ? "SET" : "MISSING",
      secretKeyEnv: obs.secretKeyEnv,
      secretKeyValue: process.env[obs.secretKeyEnv] ? "SET" : "MISSING",
    });
    let mod: { Langfuse: new (o: Record<string, unknown>) => LangfuseClient };
    try {
      const spec = "langfuse";
      mod = (await import(spec)) as unknown as typeof mod;
      console.error("[LangfuseExporter.fromConfig] langfuse module loaded successfully");
    } catch (err) {
      const msg = `[observability] pacote 'langfuse' não instalado — rode: bun add --optional langfuse`;
      console.error("[LangfuseExporter.fromConfig] import error:", msg, err);
      throw new Error(msg);
    }
    const baseUrl = process.env[obs.hostEnv] ?? "";
    const publicKey = process.env[obs.publicKeyEnv] ?? "";
    const secretKey = process.env[obs.secretKeyEnv] ?? "";
    console.error("[LangfuseExporter.fromConfig] creating client with:", {
      baseUrl: baseUrl ? `${baseUrl.substring(0, 20)}...` : "MISSING",
      publicKey: publicKey ? `${publicKey.substring(0, 10)}...` : "MISSING",
      secretKey: secretKey ? `${secretKey.substring(0, 10)}...` : "MISSING",
    });
    const client = new mod.Langfuse({
      baseUrl,
      publicKey,
      secretKey,
    });
    console.error("[LangfuseExporter.fromConfig] Langfuse client created");
    return new LangfuseExporter(client);
  }
}
