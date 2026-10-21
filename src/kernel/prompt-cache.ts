// SPEC-0013 Q41.3: breakpoint explícito de prompt cache no fim da parte estável da 1ª mensagem
// de usuário. A ordem estável → volátil (Q41.1) sozinha não rendeu (+0,20 p.p.): a mensagem ia
// como uma string só e o cache entre runs parava no fim do system. A sonda de 2026-10-07 no
// CLIProxy mostrou que, com partes de conteúdo, o proxy repassa `cache_control` ao Claude e o
// cache passa a ir até a parte marcada.
//
// A transformação vale só no fio: as mensagens internas (compactação, payload dos eventos,
// contagem de tokens) continuam com a string original. Concatenar as partes devolve o texto
// byte a byte, e modelos que não são Claude recebem o pedido de antes, sem mudança.
import { isDefaultProxy } from "./endpoint.ts";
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

/** Parte a 1ª parte de texto que tem fronteira estável (com o sistema embutido, não é a 1ª). */
function splitContent(content: MessageContent): MessageContent | null {
  if (typeof content === "string") return splitText(content);
  if (!Array.isArray(content)) return null;
  for (let i = 0; i < content.length; i++) {
    const part = content[i];
    if (!part || part.type !== "text") continue;
    const split = splitText(part.text);
    if (split) return [...content.slice(0, i), ...split, ...content.slice(i + 1)];
  }
  return null;
}

/** `[llm].system_in_first_message`: `"auto"` (só no endpoint local padrão), `true` ou `false`. */
export type SystemPlacement = "auto" | boolean;

/**
 * Sonda de 2026-10-13: o proxy local tira o `system` do pedido e o reinsere depois da 1ª
 * mensagem de usuário, numa posição que depende de haver mensagens depois dela. A 1ª chamada
 * de cada sessão sai com um formato e a 2ª com outro, e a 2ª lia 0% do cache da 1ª (no
 * finance-plan, 25% na 2ª chamada contra 85%+ da 3ª em diante). Com o texto de sistema já
 * dentro da 1ª mensagem de usuário, o formato fica igual em toda chamada e a 2ª lê 88%.
 */
export function systemInlineFor(placement: SystemPlacement, baseUrl: string): boolean {
  return placement === "auto" ? isDefaultProxy(baseUrl) : placement;
}

/**
 * Leva as mensagens `system` do começo para a frente da 1ª mensagem de usuário, como partes de
 * texto (separadas por `\n\n`). Sem `system` inicial ou sem mensagem de usuário, devolve a mesma
 * lista; nunca muta a entrada.
 */
export function inlineSystem(messages: Message[]): Message[] {
  let n = 0;
  while (messages[n]?.role === "system") n++;
  const user = messages[n];
  if (n === 0 || !user || user.role !== "user") return messages;
  const system: ContentPart[] = [];
  for (const m of messages.slice(0, n)) {
    if (typeof m.content === "string") system.push({ type: "text", text: m.content });
    else if (Array.isArray(m.content)) system.push(...m.content);
  }
  const userParts: ContentPart[] =
    typeof user.content === "string"
      ? [{ type: "text", text: user.content }]
      : Array.isArray(user.content)
        ? user.content
        : [];
  const parts = [...system, ...userParts].map((p, i, all) =>
    p.type === "text" && i < system.length && i < all.length - 1
      ? { ...p, text: `${p.text}\n\n` }
      : p,
  );
  return [{ ...user, content: parts }, ...messages.slice(n + 1)];
}

/**
 * I4 (auditoria de 2026-10-21): o 2º breakpoint, na última parte de texto da 1ª mensagem de
 * usuário. Só com o do `<run_context>`, a cauda volátil (tarefa, catálogo/preload da wiki, diff)
 * não era escrita no cache na 1ª chamada e a 2ª a pagava como criação (leitura de 18–53% na 2ª
 * chamada contra 88–95% depois). A Anthropic aceita até 4 breakpoints; nada muda de lugar.
 * A parte de imagem não recebe a marca (o dialeto OpenAI do proxy só a repassa em texto).
 */
function markTail(content: ContentPart[]): ContentPart[] {
  for (let i = content.length - 1; i >= 0; i--) {
    const part = content[i];
    if (!part || part.type !== "text") continue;
    if (part.cache_control) return content;
    const out = [...content];
    out[i] = { ...part, cache_control: CACHE_CONTROL };
    return out;
  }
  return content;
}

/**
 * Mensagens para o fio com o breakpoint na 1ª mensagem de usuário (fim da parte estável) e outro
 * no fim dela (I4). Sem fronteira, devolve a mesma lista (mesma referência); nunca muta a entrada.
 */
export function withCacheBreakpoint(messages: Message[]): Message[] {
  const i = messages.findIndex((m) => m.role === "user");
  const first = messages[i];
  if (!first) return messages;
  const split = splitContent(first.content);
  if (!Array.isArray(split)) return messages;
  const content = markTail(split);
  const out = [...messages];
  out[i] = { ...first, content };
  return out;
}

/**
 * O que vai no corpo do pedido para `model`: com breakpoint só se o modelo aceita; com o sistema
 * dentro da 1ª mensagem de usuário só para Claude e só quando `inline` (ver `systemInlineFor`).
 */
export function wireMessages(messages: Message[], model: string, inline = false): Message[] {
  if (!acceptsCacheControl(model)) return messages;
  return withCacheBreakpoint(inline ? inlineSystem(messages) : messages);
}
