// Payload de um evento de events.jsonl por `seq`: lê só o trecho (range de bytes) do evento pedido,
// usando um índice de offsets por arquivo (construído uma vez; refeito se size/mtime mudam).
// Para llm_call monta a conversa (mensagens novas); para tool_call recupera o resultado completo
// a partir da mensagem `tool` no input da próxima llm_call do mesmo agente. Sem essa llm_call, o
// resultado é o do log: `truncated` só se ele veio cortado (termina em "…", o corte do loop) e
// `pending` se o agente ainda pode chamar o modelo (run vivo: nem agent_done dele nem run_end).
import { open, stat } from "node:fs/promises";

export interface FileReader {
  stat(path: string): Promise<{ size: number; mtimeMs: number }>;
  /** Lê os bytes [start, end) do arquivo, decodificados como UTF-8. */
  readRange(path: string, start: number, end: number): Promise<string>;
}

export const bunReader: FileReader = {
  async stat(path) {
    const s = await stat(path);
    return { size: s.size, mtimeMs: s.mtimeMs };
  },
  async readRange(path, start, end) {
    const length = Math.max(0, end - start);
    const handle = await open(path, "r");
    try {
      const buf = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buf, 0, length, start);
      return buf.subarray(0, bytesRead).toString("utf8");
    } finally {
      await handle.close();
    }
  },
};

export interface ChatMessage {
  role: string;
  content: string;
  name?: string;
  tool_call_id?: string;
}

export interface ToolCallInfo {
  id: string;
  name: string;
  arguments: string;
}

export interface LlmCallEventInfo {
  seq: number;
  ts: number | null;
  agent: string | null;
  model: string | null;
  /** `reasoning_effort` enviado (hx ADR-0042); null = padrão do provedor (e todo run antigo). */
  effort: string | null;
  iteration: number | null;
  inTokens: number | null;
  outTokens: number | null;
  usd: number | null;
}

export interface LlmCallPayload {
  payload: true;
  event: LlmCallEventInfo;
  system: { chars: number; text: string };
  newMessages: ChatMessage[];
  previousSeq: number | null;
  conversationLength: number;
  output: string;
  toolCalls: ToolCallInfo[];
  messages?: ChatMessage[];
}

export interface LlmCallNoPayload {
  payload: false;
  event: LlmCallEventInfo;
}

export interface ToolCallPayload {
  payload: true;
  event: { seq: number; ts: number | null; agent: string | null; tool: string | null };
  tool: string | null;
  toolCallId: string | null;
  args: string;
  /** Os argumentos são os do log, cortados (sem a llm_call anterior com `toolCallDetails`). */
  argsTruncated: boolean;
  result: string;
  /** O resultado do log veio cortado e o texto completo não foi achado. */
  truncated: boolean;
  /** Cortado e ainda sem a próxima llm_call do agente: o texto completo chega com ela. */
  pending: boolean;
}

export interface OtherEventPayload {
  event: Record<string, unknown>;
}

export type PayloadResult = LlmCallPayload | LlmCallNoPayload | ToolCallPayload | OtherEventPayload;

type Raw = Record<string, unknown>;

interface IndexEntry {
  seq: number;
  offset: number;
  length: number;
  kind: string;
  agent: string | null;
  inputLength?: number;
}

interface FileIndex {
  entries: IndexEntry[];
  bySeq: Map<number, number>; // seq → posição em entries
}

interface CacheSlot {
  size: number;
  mtimeMs: number;
  index: Promise<FileIndex>;
}

const caches = new WeakMap<FileReader, Map<string, CacheSlot>>();

function isRaw(v: unknown): v is Raw {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseObject(text: string): Raw | null {
  try {
    const v: unknown = JSON.parse(text);
    return isRaw(v) ? v : null;
  } catch {
    return null;
  }
}

function str(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function asText(v: unknown): string {
  if (typeof v === "string") return v;
  if (v === undefined || v === null) return "";
  return JSON.stringify(v);
}

async function buildIndex(file: string, size: number, reader: FileReader): Promise<FileIndex> {
  const text = size > 0 ? await reader.readRange(file, 0, size) : "";
  const entries: IndexEntry[] = [];
  const bySeq = new Map<number, number>();
  let offset = 0;
  for (const line of text.split("\n")) {
    const length = Buffer.byteLength(line, "utf8");
    if (line.trim() !== "") {
      const raw = parseObject(line);
      const seq = raw ? num(raw.seq) : null;
      if (raw && seq !== null && !bySeq.has(seq)) {
        const entry: IndexEntry = {
          seq,
          offset,
          length,
          kind: str(raw.kind) ?? "",
          agent: str(raw.agent),
        };
        if (Array.isArray(raw.input)) entry.inputLength = raw.input.length;
        bySeq.set(seq, entries.length);
        entries.push(entry);
      }
    }
    offset += length + 1;
  }
  return { entries, bySeq };
}

async function getIndex(file: string, reader: FileReader): Promise<FileIndex> {
  const st = await reader.stat(file);
  let perFile = caches.get(reader);
  if (!perFile) {
    perFile = new Map();
    caches.set(reader, perFile);
  }
  const slot = perFile.get(file);
  if (slot && slot.size === st.size && slot.mtimeMs === st.mtimeMs) return slot.index;
  const index = buildIndex(file, st.size, reader);
  perFile.set(file, { size: st.size, mtimeMs: st.mtimeMs, index });
  index.catch(() => {
    const current = perFile.get(file);
    if (current && current.index === index) perFile.delete(file);
  });
  return index;
}

async function readEntry(file: string, entry: IndexEntry, reader: FileReader): Promise<Raw | null> {
  const text = await reader.readRange(file, entry.offset, entry.offset + entry.length);
  return parseObject(text);
}

function prettyJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

function toMessages(v: unknown): ChatMessage[] {
  if (!Array.isArray(v)) return [];
  const out: ChatMessage[] = [];
  for (const item of v) {
    if (!isRaw(item)) continue;
    const msg: ChatMessage = { role: str(item.role) ?? "", content: asText(item.content) };
    const name = str(item.name);
    if (name !== null) msg.name = name;
    const id = str(item.tool_call_id);
    if (id !== null) msg.tool_call_id = id;
    out.push(msg);
  }
  return out;
}

function toToolCalls(v: unknown): ToolCallInfo[] {
  if (!Array.isArray(v)) return [];
  const out: ToolCallInfo[] = [];
  for (const item of v) {
    if (!isRaw(item)) continue;
    out.push({
      id: str(item.id) ?? "",
      name: str(item.name) ?? "",
      arguments: prettyJson(asText(item.arguments)),
    });
  }
  return out;
}

function llmEventInfo(raw: Raw, seq: number): LlmCallEventInfo {
  return {
    seq,
    ts: num(raw.ts),
    agent: str(raw.agent),
    model: str(raw.model),
    effort: str(raw.effort),
    iteration: num(raw.iteration),
    inTokens: num(raw.inTokens),
    outTokens: num(raw.outTokens),
    usd: num(raw.usd),
  };
}

function hasInput(e: IndexEntry): boolean {
  return e.kind === "llm_call" && e.inputLength !== undefined;
}

function llmCallPayload(index: FileIndex, pos: number, raw: Raw, full: boolean): LlmCallPayload | LlmCallNoPayload {
  const entry = index.entries[pos]!;
  const event = llmEventInfo(raw, entry.seq);
  if (!Array.isArray(raw.input)) return { payload: false, event };

  const input = toMessages(raw.input);
  const firstSystem = input.find((m) => m.role === "system");

  let previous: IndexEntry | null = null;
  for (let i = pos - 1; i >= 0; i--) {
    const e = index.entries[i]!;
    if (e.agent === entry.agent && hasInput(e)) {
      previous = e;
      break;
    }
  }
  const newMessages = previous
    ? input.slice(previous.inputLength ?? 0)
    : input.filter((m) => m.role !== "system");

  const result: LlmCallPayload = {
    payload: true,
    event,
    system: { chars: firstSystem ? firstSystem.content.length : 0, text: firstSystem?.content ?? "" },
    newMessages,
    previousSeq: previous ? previous.seq : null,
    conversationLength: input.length,
    output: asText(raw.output),
    toolCalls: toToolCalls(raw.toolCallDetails),
  };
  if (full) result.messages = input;
  return result;
}

async function toolCallPayload(
  file: string,
  index: FileIndex,
  pos: number,
  raw: Raw,
  reader: FileReader,
): Promise<ToolCallPayload> {
  const entry = index.entries[pos]!;
  const cutArgs = asText(raw.args);
  const cutResult = asText(raw.result);

  // llm_call anterior do agente e posição deste tool_call entre as duas llm_calls
  let prevPos = -1;
  let ordinal = 0;
  for (let i = pos - 1; i >= 0; i--) {
    const e = index.entries[i]!;
    if (e.agent !== entry.agent) continue;
    if (e.kind === "llm_call") {
      prevPos = i;
      break;
    }
    if (e.kind === "tool_call") ordinal++;
  }

  let id: string | null = null;
  let args = cutArgs;
  let argsRecovered = false;
  if (prevPos >= 0) {
    const prevRaw = await readEntry(file, index.entries[prevPos]!, reader);
    const detail = prevRaw ? toToolCalls(prevRaw.toolCallDetails)[ordinal] : undefined;
    if (detail) {
      id = detail.id || null;
      args = detail.arguments;
      argsRecovered = true;
    }
  }

  let result = cutResult;
  let recovered = false;
  let ended = false;
  for (let i = pos + 1; i < index.entries.length; i++) {
    const e = index.entries[i]!;
    if (e.kind === "run_end" || (e.agent === entry.agent && e.kind === "agent_done")) {
      ended = true;
      break;
    }
    if (e.agent !== entry.agent || e.kind !== "llm_call") continue;
    ended = true; // a próxima llm_call já existe: o que não veio dela não vem mais
    if (id === null || !hasInput(e)) break;
    const nextRaw = await readEntry(file, e, reader);
    const msg = nextRaw ? toMessages(nextRaw.input).find((m) => m.role === "tool" && m.tool_call_id === id) : undefined;
    if (msg) {
      result = msg.content;
      recovered = true;
    }
    break;
  }
  const truncated = !recovered && cutResult.endsWith("…");

  const tool = str(raw.tool);
  return {
    payload: true,
    event: { seq: entry.seq, ts: num(raw.ts), agent: str(raw.agent), tool },
    tool,
    toolCallId: id,
    args,
    argsTruncated: !argsRecovered && cutArgs.endsWith("…"),
    result,
    truncated,
    pending: truncated && !ended,
  };
}

/** Payload do evento `seq`; `null` se o seq não existe no arquivo. */
export async function readEventPayload(
  file: string,
  seq: number,
  opts: { full?: boolean } = {},
  reader: FileReader = bunReader,
): Promise<PayloadResult | null> {
  const index = await getIndex(file, reader);
  const pos = index.bySeq.get(seq);
  if (pos === undefined) return null;
  const entry = index.entries[pos]!;
  const raw = await readEntry(file, entry, reader);
  if (!raw) return null;
  if (entry.kind === "llm_call") return llmCallPayload(index, pos, raw, opts.full === true);
  if (entry.kind === "tool_call") return toolCallPayload(file, index, pos, raw, reader);
  return { event: raw };
}
