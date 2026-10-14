// paridade: reference/harness/kernel/compaction.py
// decisão: ADR-0007 (compactação de contexto)
// Compactação de contexto (ADR-0007). Gatilho determinístico: compara o
// input_tokens da última resposta contra um teto configurável — sem lib de
// contagem de tokens. O que descartar usa um LLM (resumir com critério exige
// compreensão semântica). O corte só acontece em fronteira de turno completo
// (mensagem do assistente + todos os tool_result dela) — nunca no meio de um
// par, ou a próxima chamada à API quebra com tool_call órfão.
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RUN_CHANGED_LABEL } from "../tools/shell.ts";
import type { Spend } from "./budget.ts";
import type { EventLog } from "./events.ts";
import { payloadMessages } from "./images.ts";
import { type LLMReply, type Message, contentText } from "./llm.ts";
import { logPayloadsEnabled, redactDeep } from "./redact.ts";

const MAX_RENDER_CHARS_PER_MSG = 500;
const MAX_SUMMARY_CHARS = 4_000;

// Q35.1: resultados que a microcompactação nunca elide — o corpo de uma skill é
// o procedimento que o agente precisa seguir, e reabri-lo custa uma iteração.
const MICRO_KEEP_TOOLS = new Set(["skill_open"]);
// Q35.2: ferramentas cujo argumento `path` conta como arquivo tocado.
const WRITE_TOOLS = new Set(["write_file", "edit_file"]);
const TOUCHED_LABEL = "Files touched";
const MAX_TOUCHED_FILES = 50;
const SUMMARY_PREFIX = "[summary of ";
// Trilha S5: a compactação completa não pode resumir o procedimento de uma skill
// aberta — o corpo volta inteiro dentro da mensagem de resumo.
const SKILLS_LABEL = "Open skills (full procedure, preserved from compaction):";
// Rótulos em português de resumos gravados antes da troca de idioma (sessão
// retomada): o parser ainda os reconhece; o produtor só emite os ingleses.
const LEGACY_TOUCHED_LABEL = "Arquivos tocados";
const LEGACY_SUMMARY_PREFIX = "[resumo de ";
const LEGACY_SKILLS_LABEL = "Skills abertas (procedimento integral, preservado da compactação):";
const SKILL_BLOCK_RE = /<(open_skill|skill_aberta) (?:key|chave)="([^"]*)">\n([\s\S]*?)\n<\/\1>/g;

function isSummary(m: Message): m is Message & { content: string } {
  return (
    m.role === "user" &&
    typeof m.content === "string" &&
    (m.content.startsWith(SUMMARY_PREFIX) || m.content.startsWith(LEGACY_SUMMARY_PREFIX))
  );
}

/** Resultado de ferramenta que é erro (prefixo do protocolo, ou o legado `ERRO`). */
function isErrorResult(content: string): boolean {
  return content.startsWith("ERROR:") || content.startsWith("ERRO:");
}

export interface CompactionConfig {
  enabled: boolean;
  thresholdTokens: number;
  keepLastTurns: number;
  summarizerModel: string | null; // null = usa o modelo do próprio agente
  // SPEC-0004 §4: teto da microcompactação (elisão sem LLM). 0 = desligada.
  microThresholdTokens: number;
  microPlaceholder: string;
  // Limite de exploração (emenda ADR-0007): leituras seguidas sem escrita. Vale só para agente
  // com ferramenta que escreve arquivo (`Tool.writesFiles`: write_file/edit_file).
  // Mora aqui porque é lido do mesmo `[context]` e já chega ao AgentLoop pelo
  // mesmo caminho (`cfg.compaction`). 0 desliga cada limite.
  explorationNudgeAfter: number;
  explorationStopAfter: number;
  // Como o aviso chega ao modelo: `tool_result` = uma linha no fim do resultado da leitura que
  // cruza o limiar (sem turno extra); `user_message` = mensagem `user` separada após o turno.
  explorationNudge: ExplorationNudgeMode;
}

export type ExplorationNudgeMode = "tool_result" | "user_message";
export const EXPLORATION_NUDGE_MODES: readonly ExplorationNudgeMode[] = [
  "tool_result",
  "user_message",
];

export const DEFAULT_COMPACTION: CompactionConfig = {
  enabled: true,
  thresholdTokens: 200_000,
  keepLastTurns: 6,
  summarizerModel: null,
  microThresholdTokens: 150_000,
  microPlaceholder: "[output elided by microcompaction; rerun the tool if you need it]",
  explorationNudgeAfter: 8, // Q57.4 (A64): era 12; o aviso chegava tarde demais para mudar o rumo
  explorationStopAfter: 20,
  explorationNudge: "tool_result",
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
      lines.push(`[assistant called tools: ${names}]`);
      if (m.content) {
        lines.push(`assistant: ${contentText(m.content).slice(0, MAX_RENDER_CHARS_PER_MSG)}`);
      }
    } else if (role === "tool") {
      const content = contentText(m.content).slice(0, MAX_RENDER_CHARS_PER_MSG);
      lines.push(`[result of ${String((m as { name?: string }).name ?? "?")}]: ${content}`);
    } else {
      // SPEC-0015 I1: conteúdo em partes vira texto com `[image]` (nunca "[object Object]").
      lines.push(`${role}: ${contentText(m.content).slice(0, MAX_RENDER_CHARS_PER_MSG)}`);
    }
  }
  return lines.join("\n");
}

export function needsMicrocompaction(lastInputTokens: number, cfg: CompactionConfig): boolean {
  return cfg.enabled && cfg.microThresholdTokens > 0 && lastInputTokens >= cfg.microThresholdTokens;
}

// SPEC-0004 §4/§5.1: elide o conteúdo dos role:"tool" do MEIO (entre a cabeça
// system+tarefa e a cauda de keepLastTurns turnos) por um placeholder — sem LLM.
// Não toca assistant (os tool_calls sobrevivem, o agente pode reexecutar) nem
// user; a contagem e a ordem das mensagens não mudam, então o pareamento
// tool_call/tool_result fica intacto por construção. Não muta a entrada; se nada
// foi elidido devolve a própria lista (o chamador usa isso para não emitir evento).
export function microcompact(messages: Message[], cfg: CompactionConfig): Message[] {
  if (messages.length <= 2) return messages;
  const rest = messages.slice(2);
  const boundaries = turnBoundaries(rest);
  const keep = Math.max(1, cfg.keepLastTurns);
  if (boundaries.length <= keep) return messages;
  const tailStart = 2 + boundaries[boundaries.length - keep]!;
  let elided = 0;
  const out = messages.map((m, i) => {
    if (i < 2 || i >= tailStart || m.role !== "tool" || m.content === cfg.microPlaceholder) {
      return m;
    }
    if (MICRO_KEEP_TOOLS.has(String((m as { name?: string }).name ?? ""))) return m;
    elided += 1;
    return { ...m, content: cfg.microPlaceholder };
  });
  return elided > 0 ? out : messages;
}

// SPEC-0004 §5.2: as 6 seções, nesta ordem — o resumo vira mensagem sintética
// que a próxima compactação re-resume, então a estrutura fixa ajuda a re-resumir.
export const SUMMARIZER_SYSTEM =
  "You summarize part of a software-engineering agent's run history. Your summary " +
  "REPLACES that raw history: the agent will not see the original messages again, " +
  "so the summary is its working memory for continuing the task, not a report for a " +
  "human. Write these 6 sections, in this order, each headed by its label: " +
  "1) Goal; 2) Constraints and preferences; 3) Progress (what is done, with file " +
  "paths); 4) Key decisions (and why); 5) Next steps (the concrete next action " +
  "first); 6) Critical context (files/modules touched, errors hit and whether they " +
  "were resolved, facts needed to avoid repeating work). Drop tool outputs that " +
  "already served their purpose and exploration that led nowhere. Be dense. " +
  "Reply with the summary only, no preamble.";

function callPath(args: unknown): string | null {
  let parsed: unknown = args;
  if (typeof args === "string") {
    try {
      parsed = JSON.parse(args);
    } catch {
      return null;
    }
  }
  const path = (parsed as { path?: unknown } | null)?.path;
  return typeof path === "string" && path !== "" ? path : null;
}

// Q35.2: arquivos escritos/editados no trecho a resumir (write_file/edit_file e, desde
// a trilha S5, o que o run_command alterou), em ordem de primeira
// aparição, sem duplicar. Determinístico (não depende do resumidor lembrar) e
// herda a lista de resumos anteriores, que a re-compactação traz no meio.
export function touchedFiles(messages: Message[]): string[] {
  const seen = new Set<string>();
  const labelRe = new RegExp(`^(?:${TOUCHED_LABEL}|${LEGACY_TOUCHED_LABEL}): (.*)$`, "m");
  for (const m of messages) {
    if (isSummary(m)) {
      // Só antes das skills preservadas: o corpo de uma skill não vira arquivo tocado.
      const head = m.content.split(SKILLS_LABEL)[0]?.split(LEGACY_SKILLS_LABEL)[0] ?? "";
      const found = labelRe.exec(head)?.[1];
      if (found) {
        for (const f of found.replace(/ \(\+\d+\)$/, "").split(", ")) if (f) seen.add(f);
      }
    }
    // Trilha S5: o run_command anota no resultado os arquivos que o comando alterou.
    if (
      m.role === "tool" &&
      (m as { name?: unknown }).name === "run_command" &&
      typeof m.content === "string"
    ) {
      const line = m.content.split("\n").findLast((l) => l.startsWith(RUN_CHANGED_LABEL));
      if (line) {
        const list = line.slice(RUN_CHANGED_LABEL.length, -1).replace(/ \(\+\d+\)$/, "");
        for (const f of list.split(", ")) if (f) seen.add(f);
      }
    }
    const calls = m.tool_calls as
      | { function?: { name?: string; arguments?: unknown } }[]
      | undefined;
    if (m.role !== "assistant" || !calls) continue;
    for (const c of calls) {
      if (!WRITE_TOOLS.has(c.function?.name ?? "")) continue;
      const path = callPath(c.function?.arguments);
      if (path) seen.add(path);
    }
  }
  return [...seen];
}

function skillKey(args: unknown): string | null {
  let parsed: unknown = args;
  if (typeof args === "string") {
    try {
      parsed = JSON.parse(args);
    } catch {
      return null;
    }
  }
  const a = parsed as { name?: unknown; file?: unknown } | null;
  if (typeof a?.name !== "string" || a.name === "") return null;
  return typeof a.file === "string" && a.file !== "" ? `${a.name}/${a.file}` : a.name;
}

// Trilha S5: skills abertas (resultado de `skill_open`) em `messages`, chave → corpo,
// incluindo as que um resumo anterior já carregava. Reabertura da mesma chave
// substitui (fica o corpo mais recente); resultado de erro não conta.
export function openedSkills(messages: Message[]): Map<string, string> {
  const out = new Map<string, string>();
  const keyById = new Map<string, string>();
  for (const m of messages) {
    if (isSummary(m)) {
      for (const [, , key, body] of m.content.matchAll(SKILL_BLOCK_RE)) {
        if (key && body !== undefined) out.set(key, body);
      }
    }
    const calls = m.tool_calls as
      | { id?: string; function?: { name?: string; arguments?: unknown } }[]
      | undefined;
    if (m.role === "assistant" && calls) {
      for (const c of calls) {
        if (c.function?.name !== "skill_open" || !c.id) continue;
        const key = skillKey(c.function.arguments);
        if (key) keyById.set(c.id, key);
      }
    }
    if (m.role !== "tool" || typeof m.content !== "string") continue;
    const key = keyById.get(String((m as { tool_call_id?: unknown }).tool_call_id ?? ""));
    if (key && !isErrorResult(m.content)) out.set(key, m.content);
  }
  return out;
}

function skillsSection(skills: Map<string, string>): string {
  if (skills.size === 0) return "";
  const blocks = [...skills].map(
    ([key, body]) => `<open_skill key="${key}">\n${body}\n</open_skill>`,
  );
  return `\n\n${SKILLS_LABEL}\n${blocks.join("\n")}`;
}

function touchedSection(files: string[]): string {
  if (files.length === 0) return "";
  const shown = files.slice(0, MAX_TOUCHED_FILES).join(", ");
  const extra = files.length > MAX_TOUCHED_FILES ? ` (+${files.length - MAX_TOUCHED_FILES})` : "";
  return `\n\n${TOUCHED_LABEL}: ${shown}${extra}`;
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

// Q35.3 + Q09/D4: metadados de uma mensagem — papel, ids, nomes das ferramentas
// chamadas, tamanho e hash do conteúdo. Nada do conteúdo em si.
function messageMeta(m: Message): Record<string, unknown> {
  const content = typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? null);
  const meta: Record<string, unknown> = { role: m.role ?? "?" };
  const name = (m as { name?: unknown }).name;
  if (typeof name === "string") meta.name = name;
  const callId = (m as { tool_call_id?: unknown }).tool_call_id;
  if (typeof callId === "string") meta.tool_call_id = callId;
  const calls = m.tool_calls as { id?: string; function?: { name?: string } }[] | undefined;
  if (calls && calls.length > 0) meta.toolCalls = calls.map((c) => c.function?.name ?? "?");
  meta.chars = m.content == null ? 0 : content.length;
  meta.sha256 = sha256(content);
  return meta;
}

// Q35.3: grava o transcript PRÉ-resumo em `history-<n>.jsonl` na pasta do run, para
// que o que o resumo descartou seja auditável. Segue a regra de Q09/D4 dos eventos:
// por padrão só metadados (1ª linha = cabeçalho com contagem, hash do transcript e
// arquivos tocados; depois uma linha de metadados por mensagem); o conteúdo
// completo, redigido, só com `HX_LOG_PAYLOADS=1`. n = maior existente + 1 (vale
// também após retomada). Falha de disco não derruba a compactação.
function saveHistory(messages: Message[], runDir: string, payloads: boolean): string | null {
  try {
    mkdirSync(runDir, { recursive: true });
    let max = 0;
    for (const f of readdirSync(runDir)) {
      const n = /^history-(\d+)\.jsonl$/.exec(f)?.[1];
      if (n) max = Math.max(max, Number(n));
    }
    const name = `history-${max + 1}.jsonl`;
    const lines = payloads
      ? redactDeep(payloadMessages(messages)).map((m) => JSON.stringify(m))
      : [
          JSON.stringify({
            payloads: false,
            messages: messages.length,
            sha256: sha256(JSON.stringify(messages)),
            touchedFiles: touchedFiles(messages),
          }),
          ...messages.map((m) => JSON.stringify(messageMeta(m))),
        ];
    writeFileSync(join(runDir, name), `${lines.join("\n")}\n`, "utf8");
    return name;
  } catch {
    return null;
  }
}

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

  // SPEC-0015 H2: fonte do hook declarativo `pre_compact` — logo antes de compactar.
  log.emit("pre_compact", { droppedMessages: middle.length, keptTurns: keep });
  const historyPayloads = logPayloadsEnabled();
  const historyFile = saveHistory(messages, log.runDir, historyPayloads);
  const files = touchedFiles(middle);
  // Skill que a cauda já traz verbatim não precisa voltar no resumo.
  const skills = openedSkills(middle);
  for (const key of openedSkills(tail).keys()) skills.delete(key);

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
    content: `${SUMMARY_PREFIX}${middle.length} earlier messages, compacted automatically; it replaces them and is your working memory]\n${summaryText}${touchedSection(files)}${skillsSection(skills)}`,
  };
  log.emit("compaction", {
    droppedMessages: middle.length,
    keptTurns: keep,
    summaryTokens: reply.usage.outputTokens,
    historyFile,
    historyPayloads,
    touchedFiles: files.length,
    keptSkills: [...skills.keys()],
  });
  return [...head, summaryMsg, ...tail];
}
