// Nome do run: o determinístico sai na partida (src/observability/run-name.ts); com `[naming]
// model`, um título do modelo o substitui quando chega. Uma chamada curta sem ferramentas, em
// paralelo à 1ª fase, com prazo próprio: erro, prazo ou resposta vazia ficam no nome derivado e
// nunca atrasam nem derrubam o run. O custo entra no Spend do run e nos `llm_*` do agente `namer`.
import type { Spend } from "../kernel/budget.ts";
import type { EventLog } from "../kernel/events.ts";
import { type Message, contentText } from "../kernel/llm.ts";
import type { AgentLike } from "../kernel/loop.ts";
import { RUN_NAME_MAX, clipRunName } from "../observability/run-name.ts";

/** Agente das chamadas de nome nos eventos `llm_*` (distingue do `main`/`manager`). */
export const NAMER_AGENT = "namer";
/** Prazo da chamada de nome: passou, fica o derivado. */
export const NAMING_TIMEOUT_MS = 15_000;
/** O título precisa da tarefa, não do contexto inteiro: o começo basta. */
const TASK_CHARS = 4000;

const SYSTEM = [
  "You title coding tasks for a list of runs, so a person can tell the runs apart at a glance.",
  "Reply with one title of at most 6 words and 40 characters that says what this task does: an action and its object, a complete phrase that makes sense on its own (never a cut-off fragment, no ellipsis, no ticket ids alone). Write it in the language the task is written in.",
  "Output only the title: no quotes, no markdown, no trailing period, no preamble.",
].join("\n");

export function namingMessages(task: string): Message[] {
  return [
    { role: "system", content: SYSTEM },
    { role: "user", content: `<task>\n${task.slice(0, TASK_CHARS)}\n</task>` },
  ];
}

/** Resposta do modelo → título de uma linha (`null` quando não sobra texto). */
export function cleanModelTitle(raw: string): string | null {
  const line = raw
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (!line) return null;
  const t = line
    .replace(/^#+\s*/, "")
    .replace(/^title\s*:\s*/i, "")
    .replace(/[*`]/g, "")
    .replace(/^["'“”‘’«»]+|["'“”‘’«»]+$/g, "")
    .trim();
  const name = clipRunName(t, RUN_NAME_MAX);
  return name ? name : null;
}

export interface ModelNameDeps {
  llm: AgentLike;
  log: EventLog;
  spend: Spend;
  model: string;
  timeoutMs?: number;
  /** Fim do run ou interrupção: cancela a chamada em voo. */
  signal?: AbortSignal;
}

export type ModelNameResult = { ok: true; name: string } | { ok: false; reason: string };

/** Uma chamada ao modelo de nome; nunca lança. */
export async function modelRunName(task: string, deps: ModelNameDeps): Promise<ModelNameResult> {
  const timeout = AbortSignal.timeout(deps.timeoutMs ?? NAMING_TIMEOUT_MS);
  const signal = deps.signal ? AbortSignal.any([timeout, deps.signal]) : timeout;
  const messages = namingMessages(task);
  deps.log.emit("llm_start", { agent: NAMER_AGENT, iteration: 0, model: deps.model });
  try {
    const call = deps.llm.complete(
      messages,
      undefined,
      deps.model,
      null,
      { runId: deps.log.runId, agent: NAMER_AGENT, iteration: 0 },
      signal,
    );
    // Cliente que ignora o sinal (fakes, um fetch preso) também perde para o prazo.
    let off = (): void => {};
    const aborted = new Promise<never>((_, reject) => {
      const onAbort = (): void => reject(signal.reason);
      if (signal.aborted) onAbort();
      signal.addEventListener("abort", onAbort, { once: true });
      off = () => signal.removeEventListener("abort", onAbort);
    });
    // Quem perde a corrida rejeita depois sem ninguém esperando: não vira rejeição solta.
    aborted.catch(() => {});
    call.catch(() => {});
    const rep = await Promise.race([call, aborted]).finally(off);
    deps.spend.addLlm(rep.usage);
    if (rep.provider) deps.spend.bumpSubscription(rep.provider);
    deps.log.emit("llm_call", {
      agent: NAMER_AGENT,
      iteration: 0,
      model: rep.model ?? deps.model,
      requestedModel: rep.requestedModel ?? deps.model,
      ...(rep.durationMs !== undefined ? { durationMs: rep.durationMs } : {}),
      provider: rep.provider,
      inTokens: rep.usage.inputTokens,
      outTokens: rep.usage.outputTokens,
      usd: Math.round(rep.usage.costUsd * 1e6) / 1e6,
      toolCalls: [],
      finishReason: rep.finishReason ?? null,
    });
    const name = cleanModelTitle(contentText(rep.content));
    return name ? { ok: true, name } : { ok: false, reason: "empty" };
  } catch (e) {
    const reason = timeout.aborted
      ? "timeout"
      : deps.signal?.aborted
        ? "cancelled"
        : e instanceof Error
          ? e.message
          : String(e);
    // Cancelada pelo fim do run: nada a registrar depois do fim.
    if (reason !== "cancelled")
      deps.log.emit("llm_error", {
        agent: NAMER_AGENT,
        iteration: 0,
        model: deps.model,
        message: reason,
      });
    return { ok: false, reason };
  }
}
