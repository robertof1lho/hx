// SPEC-0013 Q41.3: breakpoint explícito de prompt cache no fim da parte estável da 1ª mensagem
// de usuário. A ordem estável → volátil (Q41.1) sozinha não rendeu (+0,20 p.p.): a mensagem ia
// como uma string só e o cache entre runs parava no fim do system. A sonda de 2026-10-07 no
// CLIProxy mostrou que, com partes de conteúdo, o proxy repassa `cache_control` ao Claude e o
// cache passa a ir até a parte marcada.
//
// A transformação vale só no fio: as mensagens internas (compactação, payload dos eventos,
// contagem de tokens) continuam com a string original. Concatenar as partes devolve o texto
// byte a byte, e modelos que não são Claude recebem o pedido de antes, sem mudança.
import type { ContentPart, Message, MessageContent } from "./llm.ts";

/** Marcas do `<run_context>` (`src/prompts/run-context.ts` monta o bloco com elas). */
export const RUN_CONTEXT_OPEN = "<run_context>";
export const RUN_CONTEXT_CLOSE = "</run_context>";
export const HANDOFF_OPEN = "<handoff>";

export const CACHE_CONTROL = { type: "ephemeral" } as const;

/**
 * Modelos que recebem `cache_control`: os Claude. A sonda viu o `gpt-oss-120b-medium` ignorar o
 * campo sem erro, mas o hx não manda o que o provedor não usa.
 */
export function acceptsCacheControl(model: string): boolean {
  return /claude/i.test(model);
}

/**
 * Fim (exclusivo) da parte estável de um texto: logo antes do `<handoff>` do 1º `<run_context>`
 * (o handoff muda por fase), senão logo depois do seu `</run_context>`. As marcas só contam no
 * começo de linha. -1 se não há bloco fechado.
 */
export function stablePrefixEnd(text: string): number {
  const open = lineStart(text, RUN_CONTEXT_OPEN, 0);
  if (open < 0) return -1;
  const close = lineStart(text, RUN_CONTEXT_CLOSE, open + RUN_CONTEXT_OPEN.length);
  if (close < 0) return -1;
  const handoff = lineStart(text, HANDOFF_OPEN, open + RUN_CONTEXT_OPEN.length);
  // `\n` antes da marca fica na parte volátil: a estável termina no fim da linha anterior.
  if (handoff >= 0 && handoff < close) return handoff - 1;
  return close + RUN_CONTEXT_CLOSE.length;
}

/** Índice de `mark` no começo de uma linha (início do texto ou depois de `\n`), a partir de `from`. */
function lineStart(text: string, mark: string, from: number): number {
  if (from === 0 && text.startsWith(mark)) return 0;
  const i = text.indexOf(`\n${mark}`, Math.max(0, from - 1));
  return i < 0 ? -1 : i + 1;
}

/** Parte um texto na fronteira estável; null quando não há fronteira ou nada vem depois dela. */
function splitText(text: string): ContentPart[] | null {
  const end = stablePrefixEnd(text);
  if (end <= 0 || end >= text.length) return null;
  return [
    { type: "text", text: text.slice(0, end), cache_control: CACHE_CONTROL },
    { type: "text", text: text.slice(end) },
  ];
}

function splitContent(content: MessageContent): MessageContent | null {
  if (typeof content === "string") return splitText(content);
  if (!Array.isArray(content)) return null;
  const i = content.findIndex((p) => p.type === "text");
  const part = content[i];
  if (!part || part.type !== "text") return null;
  const split = splitText(part.text);
  return split ? [...content.slice(0, i), ...split, ...content.slice(i + 1)] : null;
}

/**
 * Mensagens para o fio com o breakpoint na 1ª mensagem de usuário. Sem fronteira, devolve a
 * mesma lista (mesma referência); nunca muta a entrada.
 */
export function withCacheBreakpoint(messages: Message[]): Message[] {
  const i = messages.findIndex((m) => m.role === "user");
  const first = messages[i];
  if (!first) return messages;
  const content = splitContent(first.content);
  if (!content) return messages;
  const out = [...messages];
  out[i] = { ...first, content };
  return out;
}

/** O que vai no corpo do pedido para `model`: com breakpoint só se o modelo aceita. */
export function wireMessages(messages: Message[], model: string): Message[] {
  return acceptsCacheControl(model) ? withCacheBreakpoint(messages) : messages;
}
