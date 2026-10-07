// Exportadores do EventLog que `Orchestrator.create` liga antes do run existir: Langfuse
// (`[observability]`) e o fechamento da sessão do ai-memory (`[memory]` com projeto explícito).
import { join } from "node:path";
import { type Config, memoryActive } from "../config/index.ts";
import type { EventSubscriber } from "../kernel/events.ts";
import { setLogPayloads } from "../kernel/redact.ts";
import { MemoryHttpClient } from "../memory/client.ts";
import { MemoryExporter, SESSION_RECORDS_FILE } from "../memory/exporter.ts";
import { LangfuseExporter } from "../observability/langfuse.ts";

export interface RunExporters {
  langfuse?: { subscriber: EventSubscriber; waitForPending(): Promise<void> };
  memory?: MemoryExporter;
}

/** Monta os exportadores da config e acrescenta seus assinantes a `subscribers`. */
export async function startExporters(
  cfg: Config,
  subscribers: EventSubscriber[],
): Promise<RunExporters> {
  const out: RunExporters = {};
  // Antes do exportador: ele decide na construção se manda prompts e respostas.
  setLogPayloads(cfg.observability.logPayloads);
  if (cfg.observability.enabled) {
    out.langfuse = await LangfuseExporter.fromConfig(cfg);
    subscribers.push(out.langfuse.subscriber);
  }
  if (memoryActive(cfg.memory)) {
    const client = new MemoryHttpClient(
      cfg.memory.url,
      process.env[cfg.memory.tokenEnv] ?? "",
      fetch,
      { projectExplicit: cfg.memory.projectExplicit },
    );
    // SPEC-0013 Q49: o fim da run fecha a sessão e deixa o registro em memory-sessions.jsonl.
    out.memory = new MemoryExporter(client, {
      ...cfg.memory,
      recordsPath: join(cfg.runsDir, SESSION_RECORDS_FILE),
    });
    subscribers.push(out.memory.subscriber);
  }
  return out;
}
