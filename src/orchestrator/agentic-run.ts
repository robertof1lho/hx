// O laço do gerente no `--agentic` (ADR-0006): um loop só, que decide sozinho quando
// pesquisar, delegar, validar, revisar e commitar. O desfecho é código: interrupção, OOM,
// erro do LLM e o livro de eventos (`AgenticLedger`: commit final e delegações) decidem.
import { haltOutcome } from "../kernel/idle.ts";
import { LLMError } from "../kernel/llm.ts";
import type { ResourceGuard } from "../kernel/resources.ts";
import type { Runner } from "../kernel/runners.ts";
import { taskBlock } from "../prompts/run-context.ts";
import type { AgentProfile } from "../subagents/profiles.ts";
import type { ToolRegistry } from "../tools/registry.ts";
import { llmFailureClass } from "../workflows/types.ts";
import { AgenticLedger } from "./agentic-outcome.ts";
import { type AgenticSummary, type OrchestratorWiring, withRunContext } from "./types.ts";

export type AgenticWiring = Pick<
  OrchestratorWiring,
  "cfg" | "log" | "records" | "images" | "runContextFor" | "contextBlock"
>;

export interface ManagerRun {
  task: string;
  manager: AgentProfile;
  runner: Runner;
  tools: ToolRegistry;
  /** Interrupção do run (SIGINT/SIGTERM ou watchdog ocioso). */
  signal: AbortSignal;
  resources?: ResourceGuard;
}

/** Roda o gerente até o fim e fecha o run com `finishAgentic` (report e `agentic_run_end`). */
export async function runManager(w: AgenticWiring, m: ManagerRun): Promise<AgenticSummary> {
  const { manager, runner, tools, signal } = m;
  const ledger = new AgenticLedger();
  const unwatch = w.log.subscribe((rec) => ledger.observe(rec));
  // Mesma decisão da SPEC-0005 para o caminho headless de `run()`: um LLMError
  // (proxy fora, chave inválida) vira um `outcome` limpo com report.json escrito,
  // nunca um stack cru. O `finishAgentic` centraliza a escrita do relatório.
  try {
    const runContext = w.runContextFor({
      workflow: "agentic",
      phase: "RUN",
      profile: manager,
      tools,
      budget: w.cfg.budgetAgentic,
    });
    const images = w.images();
    const result = await runner.run(manager, tools, taskBlock(m.task), {
      extraContext: withRunContext(
        w.contextBlock(undefined, m.task, undefined, manager),
        runContext,
      ),
      ...(images.length ? { images } : {}),
    });
    // Trilha S1: interrupção externa fecha como no workflow (`halted_user`); o watchdog
    // ocioso (Q51), em `halted_idle`.
    if (signal.aborted) {
      return w.records.finishAgentic(haltOutcome(signal), result.iterations);
    }
    if (m.resources?.oomKilled()) {
      w.log.emit("resources_oom", { phase: "RUN", ...m.resources.report });
      return w.records.finishAgentic("halted_resources", result.iterations);
    }
    // Q52: o gerente terminar bem não basta — o commit final e as delegações decidem.
    if (result.ok)
      return w.records.finishAgentic(ledger.verdict(), result.iterations, result.output);
    return w.records.finishAgentic(
      { outcome: result.reason, incomplete: ledger.incomplete() },
      result.iterations,
      result.output,
    );
  } catch (e) {
    if (signal.aborted) {
      return w.records.finishAgentic(haltOutcome(signal), 0);
    }
    if (e instanceof LLMError) {
      w.log.emit("llm_error", { message: e.message });
      return w.records.finishAgentic(
        { outcome: "halted_llm_error", failureClass: llmFailureClass(e.status) },
        0,
      );
    }
    throw e;
  } finally {
    unwatch();
  }
}
