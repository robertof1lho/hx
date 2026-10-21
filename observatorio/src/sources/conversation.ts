// Aba "conversa" da TUI: o run contado como diálogo por agente, montado dos payloads das
// llm_call (`input` e `output`, gravados pelo loop do hx quando log_payloads está ligado).
// Em ordem cronológica, um bloco por vez de agente: a tarefa (1ª mensagem do usuário) uma vez por
// conversa, cada resposta do modelo e cada ferramenta pedida, com ✓/✗ tirado do resultado (o
// tool_call do log e, quando chega, a mensagem `tool` da próxima llm_call do agente).
// Sem nenhuma llm_call com `input`, `payload: false` — a TUI diz "sem payload gravado".
import { readFile } from "node:fs/promises";

export type ConversationEntry =
  | { kind: "task"; seq: number; text: string }
  | { kind: "user"; seq: number; text: string }
  | { kind: "assistant"; seq: number; text: string }
  | { kind: "tool"; seq: number; id: string; name: string; arg: string; ok: boolean | null };

/** Um bloco contínuo de um agente: começa quando o agente muda ou abre uma conversa nova. */
export interface ConversationTurn {
  agent: string;
  model: string | null;
  firstSeq: number;
  lastSeq: number;
  entries: ConversationEntry[];
}

export interface Conversation {
  /** Alguma llm_call do run trouxe `input`. */
  payload: boolean;
  /** Chamadas ao modelo no log, com e sem payload. */
  llmCalls: number;
  withoutPayload: number;
  /** Agentes na ordem em que falam pela primeira vez. */
  agents: string[];
  turns: ConversationTurn[];
}

type Raw = Record<string, unknown>;

interface Msg {
  role: string;
  content: string;
  tool_call_id?: string;
}

interface ToolEntry {
  kind: "tool";
  seq: number;
  id: string;
  name: string;
  arg: string;
  ok: boolean | null;
}

interface AgentState {
  inputLength: number;
  task: string;
  turn: ConversationTurn;
  /** Ferramentas pedidas pela última llm_call, na ordem; `next` casa com os tool_call do log. */
  pending: ToolEntry[];
  next: number;
  byId: Map<string, ToolEntry>;
}

const ARG_KEYS = ["path", "file_path", "command", "cmd", "pattern", "query", "url", "agent", "name", "task", "id"];
const ARG_MAX = 160;

function isRaw(v: unknown): v is Raw {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function str(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

function asText(v: unknown): string {
  if (typeof v === "string") return v;
  if (v === undefined || v === null) return "";
  return JSON.stringify(v);
}

function toMessages(v: unknown[]): Msg[] {
  const out: Msg[] = [];
  for (const item of v) {
    if (!isRaw(item)) continue;
    const msg: Msg = { role: str(item.role) ?? "", content: asText(item.content) };
    const id = str(item.tool_call_id);
    if (id !== null) msg.tool_call_id = id;
    out.push(msg);
  }
  return out;
}

function oneLine(s: string): string {
  const flat = s.replace(/\s+/g, " ").trim();
  return flat.length > ARG_MAX ? `${flat.slice(0, ARG_MAX - 1)}…` : flat;
}

/** O argumento principal de uma chamada: caminho, comando, padrão… ou o 1º texto do JSON. */
export function mainArg(args: unknown): string {
  let v: unknown = args;
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      return oneLine(v as string);
    }
  }
  if (!isRaw(v)) return v === undefined || v === null ? "" : oneLine(asText(v));
  for (const k of ARG_KEYS) {
    const s = str(v[k]);
    if (s !== null && s.trim() !== "") return oneLine(s);
  }
  for (const val of Object.values(v)) {
    const s = str(val);
    if (s !== null && s.trim() !== "") return oneLine(s);
  }
  const first = Object.values(v)[0];
  return first === undefined ? "" : oneLine(asText(first));
}

/** ✗ para erro de ferramenta (`ERROR:`/`BLOCKED:`) ou comando com saída ≠ 0 (`exit=N`). */
export function toolResultOk(result: string): boolean {
  const t = result.trimStart();
  if (t.startsWith("ERROR") || t.startsWith("BLOCKED")) return false;
  const exit = /^exit=(-?\d+)/.exec(t);
  return exit === null || exit[1] === "0";
}

/** Monta a conversa a partir do texto de um events.jsonl. */
export function buildConversation(text: string): Conversation {
  const conv: Conversation = { payload: false, llmCalls: 0, withoutPayload: 0, agents: [], turns: [] };
  const states = new Map<string, AgentState>();
  const cur: { turn: ConversationTurn | null } = { turn: null };

  const openTurn = (agent: string, model: string | null, seq: number): ConversationTurn => {
    const turn: ConversationTurn = { agent, model, firstSeq: seq, lastSeq: seq, entries: [] };
    conv.turns.push(turn);
    cur.turn = turn;
    return turn;
  };

  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRaw(raw)) continue;
    const kind = str(raw.kind);
    const agent = str(raw.agent) ?? "";
    const seq = typeof raw.seq === "number" ? raw.seq : 0;

    if (kind === "tool_call") {
      const st = states.get(agent);
      const entry = st?.pending[st.next];
      if (st && entry) {
        st.next++;
        if (entry.ok === null) entry.ok = toolResultOk(asText(raw.result));
      }
      continue;
    }
    if (kind !== "llm_call") continue;
    conv.llmCalls++;
    if (!Array.isArray(raw.input)) {
      conv.withoutPayload++;
      continue;
    }
    conv.payload = true;
    const model = str(raw.model);
    const msgs = toMessages(raw.input);
    const firstUserIdx = msgs.findIndex((m) => m.role === "user");
    const task = firstUserIdx >= 0 ? msgs[firstUserIdx]!.content : "";
    let st = states.get(agent);

    // Conversa nova: 1ª chamada do agente, histórico encolheu ou a tarefa mudou (outra rodada).
    let fresh: Msg[];
    if (!st || msgs.length < st.inputLength || task !== st.task) {
      const turn = openTurn(agent, model, seq);
      st = { inputLength: 0, task, turn, pending: [], next: 0, byId: new Map() };
      states.set(agent, st);
      if (!conv.agents.includes(agent)) conv.agents.push(agent);
      if (firstUserIdx >= 0) turn.entries.push({ kind: "task", seq, text: task });
      fresh = msgs.slice(firstUserIdx + 1).filter((m) => m.role !== "system");
    } else {
      if (cur.turn !== st.turn) st.turn = openTurn(agent, model, seq);
      fresh = msgs.slice(st.inputLength);
    }
    const turn = st.turn;
    turn.lastSeq = seq;
    if (model !== null) turn.model = model;

    for (const m of fresh) {
      if (m.role === "tool") {
        const entry = m.tool_call_id !== undefined ? st.byId.get(m.tool_call_id) : undefined;
        if (entry) entry.ok = toolResultOk(m.content);
      } else if (m.role === "user" && m.content.trim() !== "") {
        turn.entries.push({ kind: "user", seq, text: m.content });
      } else if (m.role === "assistant" && st.inputLength === 0 && m.content.trim() !== "") {
        // histórico retomado no começo da conversa; as respostas seguintes já vêm do `output`
        turn.entries.push({ kind: "assistant", seq, text: m.content });
      }
    }

    st.inputLength = msgs.length;
    const output = asText(raw.output);
    if (output.trim() !== "") turn.entries.push({ kind: "assistant", seq, text: output });
    st.pending = [];
    st.next = 0;
    const details = Array.isArray(raw.toolCallDetails) ? raw.toolCallDetails : [];
    for (const d of details) {
      if (!isRaw(d)) continue;
      const entry: ToolEntry = {
        kind: "tool",
        seq,
        id: str(d.id) ?? "",
        name: str(d.name) ?? "",
        arg: mainArg(d.arguments),
        ok: null,
      };
      turn.entries.push(entry);
      st.pending.push(entry);
      if (entry.id !== "") st.byId.set(entry.id, entry);
    }
  }
  return conv;
}

/** Lê e monta a conversa de um events.jsonl; `readText` injetável nos testes. */
export async function readConversation(
  file: string,
  readText: (path: string) => Promise<string> = (p) => readFile(p, "utf8"),
): Promise<Conversation> {
  return buildConversation(await readText(file));
}
