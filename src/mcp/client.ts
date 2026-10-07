// SPEC-0015 M1 (D12): cliente MCP genérico. Servidores de terceiros declarados em
// `[[mcp.servers]]` rodam FORA do jail, como o ai-memory (o config versionado é a autorização);
// as ferramentas deles viram ferramentas do hx em `src/tools/mcp.ts`. Dois transportes:
// stdio (processo filho, JSON-RPC 2.0 delimitado por linha) e HTTP (Streamable HTTP, como o
// cliente do ai-memory em `src/memory/client.ts`).
import type { Subprocess } from "bun";
import { killGroup } from "../operations/local.ts";

export interface McpServerConfig {
  name: string;
  /** stdio: executável lançado com `args`; exclusivo com `url`. */
  command?: string;
  args: string[];
  /** Variáveis extras do filho; valor `$NOME` lê `NOME` do ambiente do hx. */
  env: Record<string, string>;
  /** HTTP: endpoint MCP completo (ex.: `http://127.0.0.1:9000/mcp`). */
  url?: string;
  /** Teto de cada requisição (handshake, listagem, chamada). */
  timeoutS: number;
}

export interface McpToolInfo {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** `annotations.readOnlyHint` do servidor: só então a ferramenta conta como leitura. */
  readOnly: boolean;
}

export interface McpCallResult {
  text: string;
  isError: boolean;
}

export interface McpRequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

/** Uma conexão aberta com um servidor: `request` devolve o `result` ou lança. */
export interface McpConnection {
  request(method: string, params: unknown, opts?: McpRequestOptions): Promise<unknown>;
  notify(method: string, params?: unknown): Promise<void>;
  close(): void;
  /** Verdadeiro quando a conexão não serve mais (processo saiu): a próxima chamada reabre. */
  readonly dead?: boolean;
}

export interface McpEventLog {
  emit(kind: string, fields?: Record<string, unknown>): void;
  subscribe?(fn: (rec: Record<string, unknown>) => void): () => void;
}

export type McpConnector = (server: McpServerConfig, cwd: string) => McpConnection;

const MCP_PROTOCOL_VERSION = "2025-03-26";
const STDERR_TAIL = 2000;

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function rpcErrorMessage(method: string, error: unknown): string {
  return `${method}: ${String(asRecord(error).message ?? "erro JSON-RPC")}`;
}

/**
 * Ambiente do filho: o mínimo para achar executáveis e o home (PATH, HOME, locale, temporários e
 * os equivalentes do Windows) mais o `env` declarado. A chave do proxy e demais segredos do hx
 * não vazam para o servidor de terceiros.
 */
const BASE_ENV = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LC_ALL",
  "TERM",
  "TMPDIR",
  "TMP",
  "TEMP",
  "XDG_RUNTIME_DIR",
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
  "XDG_DATA_HOME",
  "SystemRoot",
  "PATHEXT",
  "ComSpec",
  "APPDATA",
  "LOCALAPPDATA",
  "USERPROFILE",
];

export function childEnv(
  declared: Record<string, string>,
  parent: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of BASE_ENV) {
    const value = parent[key];
    if (value !== undefined) env[key] = value;
  }
  for (const [key, value] of Object.entries(declared)) {
    const ref = /^\$([A-Za-z_][A-Za-z0-9_]*)$/.exec(value);
    if (ref?.[1] === undefined) env[key] = value;
    else {
      const resolved = parent[ref[1]];
      if (resolved !== undefined) env[key] = resolved;
    }
  }
  return env;
}

/** Filhos vivos de todos os servidores: o `exit` do hx os derruba mesmo sem fim de run. */
const liveChildren = new Set<Subprocess>();
let exitHookInstalled = false;

/** Também usado pelo cliente LSP (SPEC-0017 D3): o mesmo `exit` derruba os servidores LSP. */
export function trackChild(proc: Subprocess): void {
  liveChildren.add(proc);
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.on("exit", () => {
    for (const child of liveChildren) {
      try {
        killGroup(child);
      } catch {
        // já morto
      }
    }
    liveChildren.clear();
  });
}

/** O filho saiu ou foi fechado: deixa de ser derrubado no `exit`. */
export function untrackChild(proc: Subprocess): void {
  liveChildren.delete(proc);
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

/** Transporte stdio: uma mensagem JSON-RPC por linha no stdin/stdout do filho. */
export class StdioConnection implements McpConnection {
  private readonly proc: Subprocess<"pipe", "pipe", "pipe">;
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private closed = false;
  private exitReason: string | undefined;
  private stderrTail = "";

  constructor(server: McpServerConfig, cwd: string) {
    if (!server.command) throw new Error(`servidor MCP '${server.name}' sem command`);
    this.proc = Bun.spawn([server.command, ...server.args], {
      cwd,
      env: childEnv(server.env),
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      // POSIX: grupo próprio, para o fim do run derrubar também os netos (npx → node).
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    // O filho não segura o hx vivo; o fim do run e o `exit` o encerram.
    this.proc.unref();
    trackChild(this.proc);
    void this.readStdout();
    void this.readStderr();
    void this.proc.exited.then((code) => {
      liveChildren.delete(this.proc);
      const tail = this.stderrTail.trim();
      this.fail(
        this.closed
          ? "conexão fechada"
          : `processo saiu (código ${code})${tail ? `: ${tail.slice(-400)}` : ""}`,
      );
    });
  }

  get pid(): number {
    return this.proc.pid;
  }

  get dead(): boolean {
    return this.exitReason !== undefined;
  }

  private fail(reason: string): void {
    this.exitReason ??= reason;
    for (const p of this.pending.values()) p.reject(new Error(this.exitReason));
    this.pending.clear();
  }

  private async readStdout(): Promise<void> {
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      for await (const chunk of this.proc.stdout) {
        buffer += decoder.decode(chunk, { stream: true });
        let newline = buffer.indexOf("\n");
        while (newline >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (line) this.onLine(line);
          newline = buffer.indexOf("\n");
        }
      }
    } catch {
      // stream fechado com o processo: o `exited` rejeita o que estiver pendente
    }
  }

  private async readStderr(): Promise<void> {
    const decoder = new TextDecoder();
    try {
      for await (const chunk of this.proc.stderr) {
        this.stderrTail = (this.stderrTail + decoder.decode(chunk, { stream: true })).slice(
          -STDERR_TAIL,
        );
      }
    } catch {
      // idem
    }
  }

  private onLine(line: string): void {
    let message: Record<string, unknown>;
    try {
      message = asRecord(JSON.parse(line));
    } catch {
      return; // log solto no stdout: ignora
    }
    const id = message.id;
    if (typeof message.method === "string") {
      // Requisição do servidor ao cliente: só `ping` é atendida; o resto recebe "não suportado".
      if (id === undefined || id === null) return;
      const reply =
        message.method === "ping"
          ? { jsonrpc: "2.0", id, result: {} }
          : { jsonrpc: "2.0", id, error: { code: -32601, message: "method not supported" } };
      void this.write(reply).catch(() => undefined);
      return;
    }
    if (typeof id !== "number") return;
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    if (message.error !== undefined) {
      pending.reject(new Error(String(asRecord(message.error).message ?? "erro JSON-RPC")));
    } else pending.resolve(message.result);
  }

  private async write(message: Record<string, unknown>): Promise<void> {
    if (this.exitReason) throw new Error(this.exitReason);
    this.proc.stdin.write(`${JSON.stringify(message)}\n`);
    await this.proc.stdin.flush();
  }

  request(method: string, params: unknown, opts: McpRequestOptions = {}): Promise<unknown> {
    if (this.exitReason) return Promise.reject(new Error(this.exitReason));
    const id = this.nextId++;
    return new Promise<unknown>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const onAbort = (): void => settle(new Error(`${method} cancelado`));
      const settle = (error: Error | null, value?: unknown): void => {
        if (timer) clearTimeout(timer);
        opts.signal?.removeEventListener("abort", onAbort);
        this.pending.delete(id);
        if (error) reject(error);
        else resolve(value);
      };
      this.pending.set(id, {
        resolve: (value) => settle(null, value),
        reject: (error) => settle(new Error(`${method}: ${error.message}`)),
      });
      if (opts.timeoutMs !== undefined) {
        timer = setTimeout(
          () => settle(new Error(`${method}: sem resposta em ${opts.timeoutMs} ms`)),
          opts.timeoutMs,
        );
      }
      if (opts.signal) {
        if (opts.signal.aborted) return onAbort();
        opts.signal.addEventListener("abort", onAbort, { once: true });
      }
      this.write({ jsonrpc: "2.0", id, method, params }).catch((e: unknown) =>
        settle(e instanceof Error ? e : new Error(String(e))),
      );
    });
  }

  notify(method: string, params?: unknown): Promise<void> {
    return this.write({ jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.fail("conexão fechada");
    try {
      this.proc.stdin.end();
    } catch {
      // stdin já fechado
    }
    if (this.proc.exitCode === null && this.proc.signalCode === null) {
      try {
        killGroup(this.proc);
      } catch {
        // já morto
      }
    }
    liveChildren.delete(this.proc);
  }
}

type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/** Transporte HTTP (Streamable HTTP): mesmo envelope e sessão do cliente do ai-memory. */
export class HttpConnection implements McpConnection {
  private nextId = 1;
  private sessionId: string | undefined;

  constructor(
    private readonly endpoint: string,
    private readonly fetcher: Fetch = fetch,
  ) {}

  private async send(message: Record<string, unknown>, opts: McpRequestOptions): Promise<Response> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    };
    if (this.sessionId) headers["mcp-session-id"] = this.sessionId;
    const signals = [
      ...(opts.signal ? [opts.signal] : []),
      ...(opts.timeoutMs !== undefined ? [AbortSignal.timeout(opts.timeoutMs)] : []),
    ];
    const response = await this.fetcher(this.endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(message),
      ...(signals.length ? { signal: AbortSignal.any(signals) } : {}),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const session = response.headers.get("mcp-session-id");
    if (session) this.sessionId = session;
    return response;
  }

  async request(method: string, params: unknown, opts: McpRequestOptions = {}): Promise<unknown> {
    const id = this.nextId++;
    try {
      const response = await this.send({ jsonrpc: "2.0", id, method, params }, opts);
      const raw = await response.text();
      const type = response.headers.get("content-type") ?? "";
      const candidates = type.includes("text/event-stream")
        ? raw
            .split("\n")
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trim())
        : [raw];
      for (const candidate of candidates) {
        let envelope: Record<string, unknown>;
        try {
          envelope = asRecord(JSON.parse(candidate));
        } catch {
          continue; // keep-alive do SSE
        }
        if (envelope.id !== id) continue;
        if (envelope.error !== undefined) throw new Error(rpcErrorMessage(method, envelope.error));
        return envelope.result;
      }
      throw new Error(`${method}: resposta sem o envelope JSON-RPC esperado`);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      throw new Error(message.startsWith(method) ? message : `${method}: ${message}`);
    }
  }

  async notify(method: string, params?: unknown): Promise<void> {
    await this.send(
      { jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) },
      { timeoutMs: 5000 },
    );
  }

  close(): void {
    this.sessionId = undefined;
  }
}

export const defaultConnector: McpConnector = (server, cwd) =>
  server.url ? new HttpConnection(server.url) : new StdioConnection(server, cwd);

function toolInfo(raw: unknown): McpToolInfo | null {
  const tool = asRecord(raw);
  if (typeof tool.name !== "string" || !tool.name) return null;
  const schema = asRecord(tool.inputSchema);
  return {
    name: tool.name,
    description: typeof tool.description === "string" ? tool.description : "",
    inputSchema: schema.type === "object" ? schema : { type: "object", properties: {} },
    readOnly: asRecord(tool.annotations).readOnlyHint === true,
  };
}

/** Texto de um `tools/call`: partes `text`, recurso com texto; o resto vira um marcador. */
export function callResultText(raw: unknown): McpCallResult {
  const result = asRecord(raw);
  const parts = Array.isArray(result.content) ? result.content : [];
  const lines: string[] = [];
  for (const rawPart of parts) {
    const part = asRecord(rawPart);
    if (part.type === "text") lines.push(String(part.text ?? ""));
    else if (part.type === "resource") {
      const resource = asRecord(part.resource);
      lines.push(
        typeof resource.text === "string"
          ? resource.text
          : `[resource ${String(resource.uri ?? "")} ${String(resource.mimeType ?? "")}]`.trim(),
      );
    } else lines.push(`[${String(part.type ?? "content")} ${String(part.mimeType ?? "")}]`.trim());
  }
  if (!lines.length && result.structuredContent !== undefined) {
    lines.push(JSON.stringify(result.structuredContent));
  }
  return { text: lines.join("\n"), isError: result.isError === true };
}

/**
 * Um servidor declarado: handshake e listagem na partida; a conexão fica aberta para as
 * chamadas, fecha no fim do run e reabre sozinha se uma chamada chegar depois.
 */
export class McpServerHandle {
  private connection: McpConnection | undefined;
  private connecting: Promise<McpConnection> | undefined;
  tools: McpToolInfo[] = [];

  constructor(
    readonly config: McpServerConfig,
    private readonly cwd: string,
    private readonly connector: McpConnector = defaultConnector,
  ) {}

  get transport(): "stdio" | "http" {
    return this.config.url ? "http" : "stdio";
  }

  private get timeoutMs(): number {
    return Math.round(this.config.timeoutS * 1000);
  }

  private open(): Promise<McpConnection> {
    if (this.connection?.dead) this.close();
    if (this.connection) return Promise.resolve(this.connection);
    this.connecting ??= (async () => {
      const connection = this.connector(this.config, this.cwd);
      try {
        await connection.request(
          "initialize",
          {
            protocolVersion: MCP_PROTOCOL_VERSION,
            capabilities: {},
            clientInfo: { name: "hx", version: "0" },
          },
          { timeoutMs: this.timeoutMs },
        );
        await connection.notify("notifications/initialized");
      } catch (e) {
        connection.close();
        throw e;
      }
      this.connection = connection;
      return connection;
    })().finally(() => {
      this.connecting = undefined;
    });
    return this.connecting;
  }

  /** Partida: handshake + `tools/list` (com paginação), tudo dentro do `timeout_s`. */
  async start(): Promise<McpToolInfo[]> {
    const connection = await this.open();
    const tools: McpToolInfo[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      const result = asRecord(
        await connection.request("tools/list", cursor === undefined ? {} : { cursor }, {
          timeoutMs: this.timeoutMs,
        }),
      );
      for (const raw of Array.isArray(result.tools) ? result.tools : []) {
        const info = toolInfo(raw);
        if (info) tools.push(info);
      }
      if (typeof result.nextCursor !== "string" || !result.nextCursor) break;
      cursor = result.nextCursor;
    }
    this.tools = tools;
    return tools;
  }

  async call(
    tool: string,
    args: Record<string, unknown>,
    opts: { signal?: AbortSignal; timeoutMs?: number } = {},
  ): Promise<McpCallResult> {
    const connection = await this.open();
    const timeoutMs = Math.min(this.timeoutMs, opts.timeoutMs ?? Number.POSITIVE_INFINITY);
    const raw = await connection.request(
      "tools/call",
      { name: tool, arguments: args },
      {
        timeoutMs: Math.max(1, Math.round(timeoutMs)),
        ...(opts.signal ? { signal: opts.signal } : {}),
      },
    );
    return callResultText(raw);
  }

  close(): void {
    this.connection?.close();
    this.connection = undefined;
  }
}

/** Eventos que encerram o run: os filhos MCP morrem aqui (e reabrem se houver nova chamada). */
export const RUN_END_EVENTS: ReadonlySet<string> = new Set([
  "run_end",
  "agentic_run_end",
  "session_close",
]);

/** Conjunto de servidores de um run: só os que subiram e listaram ficam em `servers`. */
export class McpHub {
  private unsubscribe: () => void = () => undefined;

  private constructor(readonly servers: McpServerHandle[]) {}

  /**
   * Sobe todos em paralelo. Servidor que não sobe, não responde no `timeout_s` ou não lista
   * vira `mcp_server_failed` no log e fica de fora; o run segue sem as ferramentas dele.
   */
  static async connect(
    configs: readonly McpServerConfig[],
    opts: { log: McpEventLog; cwd: string; connector?: McpConnector },
  ): Promise<McpHub> {
    const handles = configs.map((c) => new McpServerHandle(c, opts.cwd, opts.connector));
    const ok = await Promise.all(
      handles.map(async (handle) => {
        try {
          await handle.start();
          return true;
        } catch (e) {
          handle.close();
          opts.log.emit("mcp_server_failed", {
            server: handle.config.name,
            transport: handle.transport,
            error: e instanceof Error ? e.message : String(e),
          });
          return false;
        }
      }),
    );
    const hub = new McpHub(handles.filter((_, i) => ok[i]));
    if (hub.servers.length && opts.log.subscribe) {
      hub.unsubscribe = opts.log.subscribe((rec) => {
        if (RUN_END_EVENTS.has(String(rec.kind))) hub.close();
      });
    }
    return hub;
  }

  /** Fecha as conexões (mata os filhos stdio); uma chamada posterior reabre o servidor. */
  close(): void {
    for (const server of this.servers) server.close();
  }

  /** Fecha e deixa de ouvir o fim do run. */
  dispose(): void {
    this.unsubscribe();
    this.close();
  }
}
