import { createHash } from "node:crypto";
import { redactDeep, redactForEvent } from "../kernel/redact.ts";

export interface MemoryObservation {
  project: string;
  session: string;
  kind: string;
  fields: Record<string, unknown>;
}

export interface MemorySearchHit {
  title: string;
  excerpt: string;
  path: string;
  score: number;
}

export interface MemoryHandoff {
  id: string;
  title: string;
  body: string;
  createdBy: string;
}

/** Linha de `memory_handoff_list` (somente leitura): o suficiente para achar o da sessão. */
export interface MemoryHandoffRow {
  id: string;
  /** Sessão que gerou o handoff; o `session-end` cria um com o UUID da run (`sessionUuid`). */
  fromSessionId: string;
  state: string;
}

export interface MemoryClient {
  observe(observation: MemoryObservation): Promise<void>;
  search(args: { project: string; query: string; limit?: number }): Promise<MemorySearchHit[]>;
  handoffCreate(args: { project: string; title: string; body: string; tags?: string[] }): Promise<{
    id: string;
  }>;
  /** Aceita (marca `accepted`) um handoff aberto; com `id`, exatamente esse. Não apaga nada. */
  handoffClaim(args: { project: string; id?: string }): Promise<MemoryHandoff | null>;
  handoffList(args: { project: string }): Promise<MemoryHandoffRow[]>;
  writePage(args: {
    project: string;
    path: string;
    body: string;
    tags: string[];
    pinned: boolean;
  }): Promise<void>;
  /**
   * Varredura de retenção do servidor (`memory_forget_sweep`). Com `dryRun: false` APAGA:
   * só o `hx memory prune --yes` chama assim (SPEC-0013 Q49.9); nenhum caminho automático.
   */
  forgetSweep(args: { project: string; dryRun: boolean }): Promise<Record<string, unknown>>;
}

type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/** Agente com que o hx se identifica no `/hook` (`?agent=hx`). */
const HOOK_AGENT = "hx";

/** Eventos de ciclo de vida do `/hook` que o hx usa (os demais, como pre-tool-use, não). */
const HOOK_EVENTS = [
  "session-start",
  "user-prompt",
  "post-tool-use",
  "notification",
  "session-end",
] as const;
type HookEvent = (typeof HOOK_EVENTS)[number];

/**
 * Contrato real de observação do ai-memory (v2.4.0, verificado em 2026-10-03 contra a máquina
 * local). Não existe `/observe`; o servidor aceita eventos de ciclo de vida de harness em
 * `POST /hook?event=<evento>&agent=<agente>&project=…&cwd=…`, com o JSON do hook do Claude Code
 * no corpo e resposta `202 queued`. O `session_id` precisa ser UUID para a sessão ser legível
 * por `memory_read_session_observations`. Só `user-prompt` e `notification` guardam texto;
 * `post-tool-use` guarda apenas a presença (corpo vazio): o servidor já descarta E/S de ferramenta.
 */
export const HOOK_ROUTE = `POST /hook?event=<evento>&agent=${HOOK_AGENT}&project=<projeto>`;

export interface HookContract {
  route: string;
  events: readonly string[];
  reachable: boolean;
  error: string | null;
}

/** Rota que o exportador usa e se o servidor responde (`GET /healthz`); usada pelo doctor. */
export async function resolveHookContract(
  baseUrl: string,
  fetcher: Fetch = fetch,
): Promise<HookContract> {
  const contract: HookContract = {
    route: HOOK_ROUTE,
    events: HOOK_EVENTS,
    reachable: false,
    error: null,
  };
  try {
    const response = await fetcher(`${baseUrl.replace(/\/+$/, "")}/healthz`, {
      signal: AbortSignal.timeout(2000),
    });
    contract.reachable = response.ok;
    if (!response.ok) contract.error = `/healthz respondeu ${response.status}`;
  } catch (e) {
    contract.error = String(e);
  }
  return contract;
}

/** UUID v5-like determinístico: o mesmo runId sempre cai na mesma sessão do ai-memory. */
export function sessionUuid(runId: string): string {
  const hex = createHash("sha1").update(`hx-run:${runId}`).digest("hex");
  const variant = ((Number.parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(18, 20)}-${hex.slice(20, 32)}`;
}

const MAX_NOTE_VALUE = 120;

/** `[hx] <kind> k=v …` — só escalares, redigidos e curtos; objetos/listas são descartados. */
function noteText(kind: string, fields: Record<string, unknown>): string {
  const parts = [`[hx] ${kind}`];
  for (const [key, value] of Object.entries(fields)) {
    if (typeof value === "string") {
      parts.push(`${key}=${redactForEvent(value.replace(/\s+/g, " "), MAX_NOTE_VALUE)}`);
    } else if (typeof value === "number" || typeof value === "boolean") {
      parts.push(`${key}=${value}`);
    }
  }
  return parts.join(" ");
}

const HOOK_NAMES: Record<HookEvent, string> = {
  "session-start": "SessionStart",
  "user-prompt": "UserPromptSubmit",
  "post-tool-use": "PostToolUse",
  notification: "Notification",
  "session-end": "SessionEnd",
};

const MCP_PROTOCOL_VERSION = "2025-03-26";

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String) : [];
}

/** Cliente do ai-memory sobre MCP Streamable HTTP (`POST {url}/mcp`, JSON-RPC 2.0). */
export class MemoryHttpClient implements MemoryClient {
  private readonly endpoint: string;
  private readonly token: string;
  private readonly fetcher: Fetch;
  private nextId = 1;
  private sessionId: string | undefined;
  private ready: Promise<void> | undefined;
  private readonly baseUrl: string;
  private readonly cwd: string;
  private readonly projectExplicit: boolean;
  private readonly started = new Set<string>();
  private readonly chains = new Map<string, Promise<void>>();

  constructor(
    baseUrl: string,
    token: string,
    fetcher: Fetch = fetch,
    opts: { cwd?: string; projectExplicit?: boolean } = {},
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.endpoint = `${this.baseUrl}/mcp`;
    this.token = token;
    this.fetcher = fetcher;
    this.cwd = opts.cwd ?? process.cwd();
    this.projectExplicit = opts.projectExplicit ?? false;
  }

  /**
   * Exporta um evento do hx pelo `/hook` (ver `HOOK_ROUTE`). Eventos da mesma sessão são
   * serializados: o `session-start` sempre chega antes e a falha de um não trava os seguintes.
   */
  observe(observation: MemoryObservation): Promise<void> {
    const key = observation.session;
    const previous = this.chains.get(key) ?? Promise.resolve();
    const next = previous.then(() => this.deliver(observation));
    this.chains.set(
      key,
      next.catch(() => undefined),
    );
    return next;
  }

  private async deliver(observation: MemoryObservation): Promise<void> {
    const { session, kind, fields } = observation;
    if (!this.started.has(session)) {
      await this.hook(observation, "session-start", {});
      this.started.add(session);
    }
    switch (kind) {
      case "run_start":
      case "agentic_run_start": {
        const chars = typeof fields.taskChars === "number" ? fields.taskChars : 0;
        await this.hook(observation, "user-prompt", {
          prompt: `[hx] tarefa recebida (${chars} caracteres; conteúdo omitido)`,
        });
        return;
      }
      case "tool_call": {
        const body: Record<string, unknown> = { tool_name: String(fields.tool ?? "") };
        if (fields.args !== undefined) body.tool_input = redactDeep(fields.args);
        if (fields.result !== undefined) body.tool_response = redactDeep(fields.result);
        await this.hook(observation, "post-tool-use", body);
        return;
      }
      case "run_end":
      case "agentic_run_end":
        await this.hook(observation, "notification", { message: noteText(kind, fields) });
        await this.hook(observation, "session-end", { reason: "other" });
        this.started.delete(session);
        return;
      default:
        await this.hook(observation, "notification", { message: noteText(kind, fields) });
    }
  }

  private async hook(
    observation: MemoryObservation,
    event: HookEvent,
    extra: Record<string, unknown>,
  ): Promise<void> {
    const url = new URL(`${this.baseUrl}/hook`);
    url.searchParams.set("event", event);
    url.searchParams.set("agent", HOOK_AGENT);
    url.searchParams.set("project", observation.project);
    // `[memory].project` explícito é um escopo deliberado (como o marcador `.ai-memory.toml`).
    if (this.projectExplicit) url.searchParams.set("project_src", "marker");
    url.searchParams.set("cwd", this.cwd);
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    const response = await this.fetcher(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        session_id: sessionUuid(observation.session),
        cwd: this.cwd,
        hook_event_name: HOOK_NAMES[event],
        ...extra,
      }),
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) throw new Error(`ai-memory /hook (${event}) respondeu ${response.status}`);
  }

  async search(args: { project: string; query: string; limit?: number }): Promise<
    MemorySearchHit[]
  > {
    const result = await this.callTool("memory_query", {
      query: args.query,
      project: args.project,
      ...(args.limit === undefined ? {} : { limit: args.limit }),
    });
    const hits = Array.isArray(result.hits) ? result.hits : [];
    return hits.map((raw) => {
      const hit = asRecord(raw);
      // `rank` é o bm25 do FTS5 (menor = melhor, negativo); `score` do hx é maior = melhor.
      return {
        title: String(hit.title ?? ""),
        excerpt: String(hit.snippet ?? ""),
        path: String(hit.path ?? ""),
        score: typeof hit.rank === "number" ? -hit.rank : 0,
      };
    });
  }

  async handoffCreate(args: {
    project: string;
    title: string;
    body: string;
    tags?: string[];
  }): Promise<{ id: string }> {
    // O servidor não tem `tags` nem `body`: o título vira o `summary` e o corpo, o próximo passo.
    const result = await this.callTool("memory_handoff_begin", {
      summary: args.title,
      next_steps: [args.body],
      project: args.project,
    });
    const nested = asRecord(result.handoff);
    return { id: String(result.handoff_id ?? result.id ?? nested.id ?? "") };
  }

  async handoffClaim(args: { project: string; id?: string }): Promise<MemoryHandoff | null> {
    const result = await this.callTool("memory_handoff_accept", {
      project: args.project,
      ...(args.id === undefined ? {} : { handoff_id: args.id }),
    });
    if (!result.handoff || typeof result.handoff !== "object") return null;
    const handoff = asRecord(result.handoff);
    const summary = String(handoff.summary ?? "");
    const questions = strings(handoff.open_questions);
    const steps = strings(handoff.next_steps);
    const body = [
      summary,
      questions.length ? `Perguntas em aberto:\n${questions.map((q) => `- ${q}`).join("\n")}` : "",
      steps.length ? `Próximos passos:\n${steps.map((s) => `- ${s}`).join("\n")}` : "",
    ]
      .filter(Boolean)
      .join("\n\n");
    return {
      id: String(handoff.id ?? ""),
      title: summary.split("\n")[0]?.slice(0, 120) ?? "",
      body,
      createdBy: String(handoff.from_agent ?? ""),
    };
  }

  async handoffList(args: { project: string }): Promise<MemoryHandoffRow[]> {
    const result = await this.callTool("memory_handoff_list", {
      project: args.project,
      limit: 200,
    });
    const rows = Array.isArray(result.handoffs) ? result.handoffs : [];
    return rows.map((raw) => {
      const row = asRecord(raw);
      return {
        id: String(row.id ?? ""),
        fromSessionId: String(row.from_session_id ?? ""),
        state: String(row.state ?? ""),
      };
    });
  }

  async writePage(args: {
    project: string;
    path: string;
    body: string;
    tags: string[];
    pinned: boolean;
  }): Promise<void> {
    await this.callTool("memory_write_page", {
      project: args.project,
      path: args.path,
      body: args.body,
      tags: args.tags,
      pinned: args.pinned,
    });
  }

  forgetSweep(args: { project: string; dryRun: boolean }): Promise<Record<string, unknown>> {
    return this.callTool("memory_forget_sweep", { project: args.project, dry_run: args.dryRun });
  }

  private async callTool(
    name: string,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    await this.initialize();
    const reply = await this.rpc("tools/call", { name, arguments: args });
    const content = Array.isArray(reply.content) ? reply.content : [];
    const text = content
      .map((part) => asRecord(part))
      .filter((part) => part.type === "text")
      .map((part) => String(part.text ?? ""))
      .join("\n");
    if (reply.isError === true) throw new Error(`ai-memory: ${name} falhou: ${text}`);
    try {
      return asRecord(JSON.parse(text));
    } catch {
      return {};
    }
  }

  /** Handshake do MCP uma vez; se falhar, não fica em cache (a próxima chamada tenta de novo). */
  private initialize(): Promise<void> {
    this.ready ??= (async () => {
      await this.rpc("initialize", {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "hx", version: "0" },
      });
      await this.send({ jsonrpc: "2.0", method: "notifications/initialized" });
    })().catch((error: unknown) => {
      this.ready = undefined;
      this.sessionId = undefined;
      throw error;
    });
    return this.ready;
  }

  private async rpc(method: string, params: unknown): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    const response = await this.send({ jsonrpc: "2.0", id, method, params });
    const envelope = await this.decode(response, id);
    if (envelope.error !== undefined) {
      const detail = asRecord(envelope.error);
      throw new Error(`ai-memory: ${method} falhou: ${String(detail.message ?? "erro JSON-RPC")}`);
    }
    return asRecord(envelope.result);
  }

  private async send(message: Record<string, unknown>): Promise<Response> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    };
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    if (this.sessionId) headers["mcp-session-id"] = this.sessionId;
    const response = await this.fetcher(this.endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(message),
    });
    if (!response.ok) throw new Error(`ai-memory respondeu ${response.status}`);
    const session = response.headers.get("mcp-session-id");
    if (session) this.sessionId = session;
    return response;
  }

  private async decode(response: Response, id: number): Promise<Record<string, unknown>> {
    const raw = await response.text();
    const type = response.headers.get("content-type") ?? "";
    const candidates = type.includes("text/event-stream")
      ? raw
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trim())
      : [raw];
    for (const candidate of candidates) {
      try {
        const envelope = asRecord(JSON.parse(candidate));
        if (envelope.id === id) return envelope;
      } catch {
        // linha de SSE que não é JSON (keep-alive): ignora
      }
    }
    throw new Error(`ai-memory: resposta sem o envelope JSON-RPC esperado (id ${id})`);
  }
}
