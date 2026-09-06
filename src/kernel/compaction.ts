// paridade: reference/harness/kernel/compaction.py
// Compactação de contexto (ADR-0007). Gatilho determinístico: compara o
// input_tokens da última resposta contra um teto configurável — sem lib de
// contagem de tokens. O que descartar usa um LLM (resumir com critério exige
// compreensão semântica). O corte só acontece em fronteira de turno completo
// (mensagem do assistente + todos os tool_result dela) — nunca no meio de um
// par, ou a próxima chamada à API quebra com tool_call órfão.
import type { Spend } from "./budget.ts";
import type { EventLog } from "./events.ts";
import type { LLMReply, Message } from "./llm.ts";

const MAX_RENDER_CHARS_PER_MSG = 500;
const MAX_SUMMARY_CHARS = 4_000;

export interface CompactionConfig {
  enabled: boolean;
  thresholdTokens: number;
  keepLastTurns: number;
  summarizerModel: string | null; // null = usa o modelo do próprio agente
}

export const DEFAULT_COMPACTION: CompactionConfig = {
  enabled: true,
  thresholdTokens: 200_000,
  keepLastTurns: 6,
  summarizerModel: null,
};

// Estrutural de propósito: o `AgentLoop.llm` (tipado AgentLike) satisfaz isto sem
// que compaction.ts precise importar de loop.ts (evita ciclo).
export interface Summarizer {
  complete(messages: Message[], tools?: unknown, model?: string | null): Promise<LLMReply>;
}

export function needsCompaction(lastInputTokens: number, cfg: CompactionConfig): boolean {
  return cfg.enabled && lastInputTokens >= cfg.thresholdTokens;
}

// Índices onde começa cada 'turno' (uma mensagem do assistente, com ou sem
// tool_calls). Cortar exatamente nesses pontos nunca separa um tool_call do seu
// tool_result, porque todo tool_result vem sempre depois do assistant que o
// pediu e antes do próximo assistant.
export function turnBoundaries(messages: Message[]): number[] {
  const out: number[] = [];
  messages.forEach((m, i) => {
    if (m.role === "assistant") out.push(i);
  });
  return out;
}

function render(messages: Message[]): string {
  const lines: string[] = [];
  for (const m of messages) {
    const role = m.role ?? "?";
    const toolCalls = m.tool_calls as { function?: { name?: string } }[] | undefined;
    if (role === "assistant" && toolCalls && toolCalls.length > 0) {
      const names = toolCalls.map((c) => c.function?.name ?? "?").join(", ");
      lines.push(`[assistant chamou ferramentas: ${names}]`);
      if (m.content) {
        lines.push(`assistant: ${String(m.content).slice(0, MAX_RENDER_CHARS_PER_MSG)}`);
      }
    } else if (role === "tool") {
      const content = String(m.content ?? "").slice(0, MAX_RENDER_CHARS_PER_MSG);
      lines.push(`[resultado de ${String((m as { name?: string }).name ?? "?")}]: ${content}`);
    } else {
      lines.push(`${role}: ${String(m.content ?? "").slice(0, MAX_RENDER_CHARS_PER_MSG)}`);
    }
  }
  return lines.join("\n");
}

const SUMMARIZER_SYSTEM =
  "Você resume o histórico de uma execução de agente de engenharia de software " +
  "para SUBSTITUIR o histórico bruto — não é um resumo para humano ler por " +
  "prazer, é a memória de trabalho que o próprio agente vai usar para continuar " +
  "a tarefa. Preserve: decisões tomadas e por quê, erros encontrados e como " +
  "foram resolvidos (ou não), arquivos/módulos já tocados, e qualquer fato " +
  "necessário para não repetir trabalho. Descarte: saídas de ferramenta que já " +
  "cumpriram seu papel, exploração que não levou a nada. Seja denso. Responda só " +
  "com o resumo, sem preâmbulo.";

// Substitui o meio do histórico por um resumo, preservando cabeça (system +
// tarefa original) e cauda (os keepLastTurns turnos mais recentes) intactos. Se
// não houver meio suficiente para valer a pena, não faz nada.
export async function compact(
  messages: Message[],
  llm: Summarizer,
  spend: Spend,
  cfg: CompactionConfig,
  log: EventLog,
  defaultModel: string | null,
): Promise<Message[]> {
  if (messages.length < 2) return messages;
  const head = messages.slice(0, 2); // system + tarefa original — nunca compactados
  const rest = messages.slice(2);
  const boundaries = turnBoundaries(rest);
  const keep = Math.max(1, cfg.keepLastTurns);
  if (boundaries.length <= keep) {
    log.emit("compaction_skipped", { reason: "poucos_turnos", turns: boundaries.length });
    return messages;
  }

  const cut = boundaries[boundaries.length - keep]!;
  const middle = rest.slice(0, cut);
  const tail = rest.slice(cut);
  if (middle.length === 0) return messages;

  const reply = await llm.complete(
    [
      { role: "system", content: SUMMARIZER_SYSTEM },
      { role: "user", content: render(middle) },
    ],
    undefined,
    cfg.summarizerModel ?? defaultModel,
  );
  spend.addLlm(reply.usage);
  const summaryText = (reply.content ?? "").trim().slice(0, MAX_SUMMARY_CHARS);
  const summaryMsg: Message = {
    role: "user",
    content: `[resumo de ${middle.length} mensagens anteriores, compactadas automaticamente]\n${summaryText}`,
  };
  log.emit("compaction", {
    droppedMessages: middle.length,
    keptTurns: keep,
    summaryTokens: reply.usage.outputTokens,
  });
  return [...head, summaryMsg, ...tail];
}
