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

export interface MemoryClient {
  observe(observation: MemoryObservation): Promise<void>;
  search(args: { project: string; query: string; limit?: number }): Promise<MemorySearchHit[]>;
  handoffCreate(args: { project: string; title: string; body: string; tags?: string[] }): Promise<{
    id: string;
  }>;
  handoffClaim(args: { project: string; id?: string }): Promise<MemoryHandoff | null>;
}

type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/**
 * O servidor ai-memory não tem API de observação. SPEC-0013 L16 (verificado em 2026-10-03
 * contra o ai-memory 2.4.0 local): ele expõe só `POST /mcp` (MCP Streamable HTTP, onde as
 * ferramentas `memory_*` leem/gravam PÁGINAS e handoffs), `POST /hook` (eventos de ciclo de
 * vida de um harness: sessão, prompt, tool use) e `GET /healthz`. Não há `/observe`.
 * Gravar um evento do hx como página de wiki poluiria a memória durável, e fingi-lo como
 * evento de harness forjaria sessões; por isso o exportador falha de forma explícita (vira
 * `memory_export_failed`) em vez de tentar uma rota que não existe.
 */
export class MemoryObserveUnsupportedError extends Error {
  constructor() {
    super(
      "o servidor ai-memory não expõe API de observação (só /mcp, /hook para eventos de harness e /healthz); " +
        "observações do hx não são exportadas — use memory_search/memory_handoff_* ou desligue [memory].enabled",
    );
    this.name = "MemoryObserveUnsupportedError";
  }
}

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

  constructor(baseUrl: string, token: string, fetcher: Fetch = fetch) {
    this.endpoint = `${baseUrl.replace(/\/+$/, "")}/mcp`;
    this.token = token;
    this.fetcher = fetcher;
  }

  async observe(_observation: MemoryObservation): Promise<void> {
    throw new MemoryObserveUnsupportedError();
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
