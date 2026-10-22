import { isObj } from "./util.ts";

export interface ContextPolicy {
  maxInputTokens: number;
  keepRecentTokens: number;
  microcompactAt: number;
  fullcompactAt: number;
}

export interface ContextStats {
  estimatedBefore: number;
  estimatedAfter: number;
  toolOutputsElided: number;
  messagesRemoved: number;
  compacted: "none" | "micro" | "full";
  hardTrimmed?: boolean;
}

const PLACEHOLDER = "[tool output elided by context compaction]";

/** Compacta apenas o histórico da requisição; não altera o estado persistido da sessão. */
export function compactContext(
  messages: unknown[],
  policy: ContextPolicy,
): {
  messages: unknown[];
  stats: ContextStats;
};
export function compactContext(
  messages: unknown[],
  policy: ContextPolicy,
  countTokens?: (value: unknown) => number,
): { messages: unknown[]; stats: ContextStats };
export function compactContext(
  messages: unknown[],
  policy: ContextPolicy,
  countTokens: (value: unknown) => number = estimateTokens,
): { messages: unknown[]; stats: ContextStats } {
  const before = countTokens(messages);
  const stats: ContextStats = {
    estimatedBefore: before,
    estimatedAfter: before,
    toolOutputsElided: 0,
    messagesRemoved: 0,
    compacted: "none",
    hardTrimmed: false,
  };
  if (before <= 0 || before < policy.maxInputTokens * policy.microcompactAt) {
    return { messages: normalizeToolHistory(messages), stats };
  }

  const micro = microcompact(messages, policy.keepRecentTokens, stats, countTokens);
  stats.estimatedAfter = countTokens(micro);
  stats.compacted = "micro";
  if (stats.estimatedAfter < policy.maxInputTokens * policy.fullcompactAt) {
    const normalized = normalizeToolHistory(micro);
    stats.estimatedAfter = countTokens(normalized);
    return { messages: normalized, stats };
  }

  const full = fullcompact(micro, policy.keepRecentTokens, stats, countTokens);
  const normalized = normalizeToolHistory(full);
  stats.estimatedAfter = countTokens(normalized);
  stats.compacted = "full";
  return { messages: normalized, stats };
}

/**
 * Garante o teto do payload efetivamente enviado ao provider. A compactação
 * normal preserva a cauda; esta etapa é uma última barreira após a injeção de
 * memória, que pode aumentar novamente o prompt.
 */
export function fitContextToBudget(
  messages: unknown[],
  maxInputTokens: number,
  countTokens: (value: unknown) => number = estimateTokens,
): { messages: unknown[]; removed: number; trimmed: boolean } {
  const limit = Math.max(1, maxInputTokens);

  // countTokens(normalizeToolHistory(messages.slice(k))) é monotonicamente
  // não-crescente em k: começar a normalização mais adiante só pode reduzir o
  // conjunto de tool_use pendentes disponível para as mensagens seguintes, o
  // que só pode encolher (nunca aumentar) o conjunto de sobreviventes. Isso
  // torna o predicado "cabe no orçamento" monotônico em k, permitindo achar
  // o menor corte com busca binária (O(log n) avaliações) em vez de testar
  // prefixo a prefixo (O(n) avaliações, cada uma re-serializando o histórico
  // inteiro — O(n²) no total para sessões longas).
  const fits = (k: number): boolean => {
    const candidate = normalizeToolHistory(messages.slice(k));
    return candidate.length <= 1 || countTokens(candidate) <= limit;
  };

  let lo = 0;
  let hi = messages.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (fits(mid)) hi = mid;
    else lo = mid + 1;
  }

  let result = normalizeToolHistory(messages.slice(lo));
  const removed = messages.length - result.length;
  // Um único turno gigantesco ainda precisa de uma saída segura. Preservamos
  // o papel e truncamos somente conteúdo textual, sem inventar mensagens.
  if (result.length === 1 && countTokens(result) > limit) {
    const message = result[0];
    if (isObj(message) && typeof message.content === "string") {
      const maxChars = Math.max(16, limit * 4);
      result = [{ ...message, content: message.content.slice(0, maxChars) }];
    }
  }
  return { messages: result, removed, trimmed: removed > 0 || result.length !== messages.length };
}

export function estimateTokens(value: unknown): number {
  return Math.ceil((JSON.stringify(value)?.length ?? 0) / 4);
}

function microcompact(
  messages: unknown[],
  keepRecentTokens: number,
  stats: ContextStats,
  countTokens: (value: unknown) => number,
): unknown[] {
  const boundary = recentBoundary(messages, keepRecentTokens, countTokens);
  return messages.map((message, index) => {
    if (index >= boundary || !isObj(message) || !Array.isArray(message.content)) return message;
    let changed = false;
    const content = message.content.map((part) => {
      if (!isObj(part) || part.type !== "tool_result") return part;
      changed = true;
      stats.toolOutputsElided += 1;
      return { ...part, content: PLACEHOLDER };
    });
    return changed ? { ...message, content } : message;
  });
}

function fullcompact(
  messages: unknown[],
  keepRecentTokens: number,
  stats: ContextStats,
  countTokens: (value: unknown) => number,
): unknown[] {
  const boundary = recentBoundary(messages, keepRecentTokens, countTokens);
  if (boundary <= 0) return messages;
  const old = messages.slice(0, boundary);
  const tail = messages.slice(boundary);
  const excerpts = old
    .filter(isObj)
    .map((message) => `${String(message.role ?? "context")}: ${textOf(message).slice(0, 280)}`)
    .filter((line) => line.length > 12)
    .slice(-20)
    .join("\n");
  stats.messagesRemoved = old.length;
  return [
    {
      role: "user",
      content: `[context compacted deterministically]\nResumo dos eventos anteriores (consulte arquivos/ferramentas se necessário):\n${excerpts}`,
    },
    ...tail,
  ];
}

function recentBoundary(
  messages: unknown[],
  keepRecentTokens: number,
  countTokens: (value: unknown) => number,
): number {
  const budget = Math.max(1, keepRecentTokens);
  const fixedOverhead = countTokens([]);
  let used = 0;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    used += Math.max(1, countTokens([messages[index]]) - fixedOverhead);
    if (used > budget) return index + 1;
  }
  return 0;
}

function textOf(message: Record<string, unknown>): string {
  if (typeof message.content === "string") return message.content;
  return JSON.stringify(message.content ?? "");
}

/**
 * Mantém a invariável exigida pela API Anthropic: cada tool_result precisa
 * estar na mensagem imediatamente posterior ao assistant que contém o
 * tool_use correspondente. Se um dos lados de um par foi removido durante a
 * compactação, removemos o outro lado em vez de enviar um histórico inválido.
 */
function normalizeToolHistory(messages: unknown[]): unknown[] {
  const result: unknown[] = [];
  const pendingToolUses = new Set<string>();

  for (const message of messages) {
    if (!isObj(message)) {
      result.push(message);
      continue;
    }

    const content = Array.isArray(message.content) ? message.content : null;
    const toolUses =
      content
        ?.filter(isObj)
        .filter((part) => part.type === "tool_use")
        .map((part) => String(part.id ?? "").trim())
        .filter(Boolean) ?? [];

    const toolResults =
      content
        ?.filter(isObj)
        .filter((part) => part.type === "tool_result")
        .map((part) => String(part.tool_use_id ?? "").trim())
        .filter(Boolean) ?? [];

    if (toolResults.length > 0) {
      const validResults = new Set(toolResults.filter((id) => pendingToolUses.has(id)));
      if (validResults.size === 0) continue;
      const filteredContent = content!.filter((part) => {
        if (!isObj(part) || part.type !== "tool_result") return true;
        return validResults.has(String(part.tool_use_id ?? "").trim());
      });
      if (filteredContent.length === 0) continue;
      result.push({ ...message, content: filteredContent });
      for (const id of validResults) pendingToolUses.delete(id);
      continue;
    }

    result.push(message);
    for (const id of toolUses) pendingToolUses.add(id);
  }

  return result;
}

export function hasValidToolHistory(messages: unknown[]): boolean {
  const pending = new Set<string>();
  for (const message of messages) {
    if (!isObj(message) || !Array.isArray(message.content)) continue;
    const uses = message.content.filter(isObj).filter((part) => part.type === "tool_use");
    const results = message.content.filter(isObj).filter((part) => part.type === "tool_result");
    if (results.length > 0) {
      if (
        uses.length > 0 ||
        results.some((part) => !pending.has(String(part.tool_use_id ?? "").trim()))
      ) {
        return false;
      }
      for (const part of results) pending.delete(String(part.tool_use_id ?? "").trim());
    }
    for (const part of uses) {
      const id = String(part.id ?? "").trim();
      if (!id) return false;
      pending.add(id);
    }
  }
  return true;
}
