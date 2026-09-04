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
    usage: { input: number; output: number };
    metadata?: unknown;
  }): void;
  update(a: { output?: unknown; metadata?: unknown }): void;
}

export interface LangfuseClient {
  trace(a: { name: string; input?: unknown; metadata?: unknown }): LangfuseTrace;
  flush(): void | Promise<void>;
}

const num = (v: unknown): number => (typeof v === "number" ? v : 0);

export class LangfuseExporter {
  private readonly client: LangfuseClient;
  private readonly runName: string;
  private readonly traces = new Map<string, LangfuseTrace>();

  constructor(client: LangfuseClient, runName = "hx") {
    this.client = client;
    this.runName = runName;
  }

  readonly subscriber: EventSubscriber = (rec) => {
    const kind = rec.kind;
    const runId = String(rec.runId ?? "");
    if (kind === "run_start" || kind === "agentic_run_start") {
      this.traces.set(
        runId,
        this.client.trace({ name: this.runName, input: rec.task, metadata: { runId } }),
      );
    } else if (kind === "llm_call") {
      const trace = this.traces.get(runId);
      if (!trace) return;
      trace.generation({
        name: `${String(rec.agent)}#${String(rec.iteration)}`,
        model: String(rec.model ?? ""),
        usage: { input: num(rec.inTokens), output: num(rec.outTokens) },
        metadata: { usdEstimado: num(rec.usd) },
      });
    } else if (kind === "run_end" || kind === "agentic_run_end") {
      const trace = this.traces.get(runId);
      if (trace) trace.update({ output: rec.outcome, metadata: rec.spend });
      this.traces.delete(runId);
      void this.client.flush();
    }
  };

  static async fromConfig(cfg: Config): Promise<LangfuseExporter> {
    const obs = cfg.observability;
    let mod: { Langfuse: new (o: Record<string, unknown>) => LangfuseClient };
    try {
      const spec = "langfuse";
      mod = (await import(spec)) as unknown as typeof mod;
    } catch {
      throw new Error(
        "[observability] pacote 'langfuse' não instalado — rode: bun add --optional langfuse",
      );
    }
    const client = new mod.Langfuse({
      baseUrl: process.env[obs.hostEnv] ?? "",
      publicKey: process.env[obs.publicKeyEnv] ?? "",
      secretKey: process.env[obs.secretKeyEnv] ?? "",
    });
    return new LangfuseExporter(client);
  }
}
