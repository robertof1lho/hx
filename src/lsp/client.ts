// SPEC-0017 / ADR-0029: cliente LSP mínimo, só leitura. Servidores declarados em
// `[[lsp.servers]]` rodam FORA do jail, como os servidores MCP (o config versionado é a
// autorização); sobem sob demanda na primeira chamada do run, um processo por entrada, e morrem
// no fim do run (`RUN_END_EVENTS`) ou no `exit` do hx (`trackChild`). Transporte: stdio com o
// enquadramento `Content-Length: N\r\n\r\n<json>` do LSP, que o `StdioConnection` do MCP (uma
// mensagem por linha) não fala. Superfície: definição, referências, hover e os diagnósticos
// publicados (`textDocument/publishDiagnostics`); nada que edite código.
// SPEC-0017 §9: nenhuma resposta sai antes do servidor dar o projeto por carregado (`$/progress`
// begin/end, com teto) e todo documento já aberto é ressincronizado com o disco antes de cada
// chamada — senão o servidor responde certo sobre um texto velho ou pelo modo só-sintaxe.
import { statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, isAbsolute, resolve as resolvePath } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Subprocess } from "bun";
import { RUN_END_EVENTS, childEnv, trackChild, untrackChild } from "../mcp/client.ts";
import { killGroup } from "../operations/local.ts";

export interface LspServerConfig {
  name: string;
  /** Executável do language server, lançado com `args` (ex.: `typescript-language-server`). */
  command: string;
  args: string[];
  /** Variáveis extras do filho; valor `$NOME` lê `NOME` do ambiente do hx. */
  env: Record<string, string>;
  /** Raiz do workspace: caminho relativo à raiz do projeto ou `file://…`; padrão a raiz. */
  rootUri?: string;
  /** Extensões (`.ts`, minúsculas) ou `languageId` (`typescript`) que o servidor cobre. */
  languages: string[];
  /** Teto de cada requisição (partida, definição, hover…) e da espera por diagnósticos. */
  timeoutS: number;
  /** Teto da espera pelo fim do carregamento (`$/progress` end); padrão 30 s. */
  readyTimeoutS?: number;
  /** `initializationOptions` do `initialize`, literal (ex.: `{ tsserver: { useSyntaxServer } }`). */
  initializationOptions?: Record<string, unknown>;
  /**
   * Janela de silêncio que confirma a partida: depois do 1º documento aberto, sem `$/progress`
   * ativo por este tempo, o servidor está pronto. Padrão `DEFAULT_PROGRESS_GRACE_MS`.
   */
  progressGraceMs?: number;
}

const DEFAULT_READY_TIMEOUT_S = 30;
/**
 * O typescript-language-server só começa a carregar o projeto no 1º `didOpen` e anuncia o
 * `$/progress` begin depois de um `window/workDoneProgress/create`: sem esta janela, a 1ª
 * requisição passa antes do begin e cai no servidor só-sintaxe.
 */
export const DEFAULT_PROGRESS_GRACE_MS = 1000;
/** Mensagem do `ERROR:` quando o carregamento não termina no teto (SPEC-0017 §9, defeito 1). */
export const NOT_READY_MESSAGE = "server still indexing, retry in a few seconds";

/** Erro de "ainda carregando": vira a mensagem sozinha, sem prefixo do método. */
export class LspNotReadyError extends Error {
  constructor() {
    super(NOT_READY_MESSAGE);
    this.name = "LspNotReadyError";
  }
}

/**
 * Falha de partida explicada: o typescript-language-server sem `tsserver.js` (o `typescript@7`
 * não traz) recusa o `initialize`; a mensagem crua não diz o que instalar.
 */
export function explainStartFailure(message: string): string {
  if (/tsserver/i.test(message) || /valid TypeScript installation/i.test(message)) {
    return `${message} — typescript-language-server needs TypeScript 5 (typescript@7 ships no tsserver.js): npm i -D typescript-language-server typescript@5`;
  }
  return message;
}

export interface LspEventLog {
  emit(kind: string, fields?: Record<string, unknown>): void;
  subscribe?(fn: (rec: Record<string, unknown>) => void): () => void;
}

export interface LspPosition {
  line: number;
  character: number;
}

export interface LspLocation {
  uri: string;
  range: { start: LspPosition; end: LspPosition };
}

export interface LspDiagnostic {
  range: { start: LspPosition; end: LspPosition };
  severity?: number;
  source?: string;
  message: string;
}

export interface LspRequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

const STDERR_TAIL = 2000;

/** `languageId` do `didOpen` por extensão; extensão fora da tabela usa o nome sem o ponto. */
const LANGUAGE_IDS: Record<string, string> = {
  ".ts": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".tsx": "typescriptreact",
  ".js": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".jsx": "javascriptreact",
  ".py": "python",
  ".pyi": "python",
  ".go": "go",
  ".rs": "rust",
  ".java": "java",
  ".kt": "kotlin",
  ".rb": "ruby",
  ".php": "php",
  ".c": "c",
  ".h": "c",
  ".cpp": "cpp",
  ".cc": "cpp",
  ".hpp": "cpp",
  ".cs": "csharp",
  ".swift": "swift",
  ".lua": "lua",
  ".sh": "shellscript",
  ".json": "json",
  ".md": "markdown",
};

export function languageIdFor(ext: string): string {
  return LANGUAGE_IDS[ext] ?? ext.replace(/^\./, "");
}

/** Extensão do arquivo, minúscula; vazia sem extensão. */
export function fileExtension(file: string): string {
  return extname(file).toLowerCase();
}

/** Servidor que cobre o arquivo (por extensão ou `languageId`); o primeiro declarado vence. */
export function serverFor<T extends Pick<LspServerConfig, "languages">>(
  servers: readonly T[],
  file: string,
): T | undefined {
  const ext = fileExtension(file);
  if (!ext) return undefined;
  const id = languageIdFor(ext);
  return servers.find((s) => s.languages.includes(ext) || s.languages.includes(id));
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Uma mensagem JSON-RPC com o cabeçalho `Content-Length` em bytes (UTF-8). */
export function encodeMessage(message: Record<string, unknown>): Uint8Array {
  const body = encoder.encode(JSON.stringify(message));
  const head = encoder.encode(`Content-Length: ${body.length}\r\n\r\n`);
  const out = new Uint8Array(head.length + body.length);
  out.set(head);
  out.set(body, head.length);
  return out;
}

const HEADER_END = [13, 10, 13, 10];

function indexOfHeaderEnd(buf: Uint8Array): number {
  outer: for (let i = 0; i + 3 < buf.length; i++) {
    for (let j = 0; j < 4; j++) if (buf[i + j] !== HEADER_END[j]) continue outer;
    return i;
  }
  return -1;
}

/** Leitor incremental: junta pedaços do stdout e devolve as mensagens completas. */
export class MessageReader {
  private buffer = new Uint8Array(0);

  push(chunk: Uint8Array): Record<string, unknown>[] {
    const merged = new Uint8Array(this.buffer.length + chunk.length);
    merged.set(this.buffer);
    merged.set(chunk, this.buffer.length);
    this.buffer = merged;
    const out: Record<string, unknown>[] = [];
    for (;;) {
      const end = indexOfHeaderEnd(this.buffer);
      if (end < 0) break;
      const header = decoder.decode(this.buffer.subarray(0, end));
      const length = Number(/content-length:\s*(\d+)/i.exec(header)?.[1] ?? Number.NaN);
      const start = end + 4;
      if (!Number.isFinite(length)) {
        // cabeçalho sem tamanho: descarta e tenta o próximo
        this.buffer = this.buffer.slice(start);
        continue;
      }
      if (this.buffer.length < start + length) break;
      const body = decoder.decode(this.buffer.subarray(start, start + length));
      this.buffer = this.buffer.slice(start + length);
      try {
        const parsed: unknown = JSON.parse(body);
        if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
          out.push(parsed as Record<string, unknown>);
        }
      } catch {
        // corpo que não é JSON: ignora
      }
    }
    return out;
  }
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

/** Processo de um language server: requisições, notificações e pedidos do servidor. */
export class LspConnection {
  private readonly proc: Subprocess<"pipe", "pipe", "pipe">;
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private closed = false;
  private exitReason: string | undefined;
  private stderrTail = "";

  constructor(
    config: LspServerConfig,
    cwd: string,
    private readonly onNotification: (method: string, params: unknown) => void,
  ) {
    this.proc = Bun.spawn([config.command, ...config.args], {
      cwd,
      env: childEnv(config.env),
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      // POSIX: grupo próprio, para o fim do run derrubar também os netos (npx → node).
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    this.proc.unref();
    trackChild(this.proc);
    void this.readStdout();
    void this.readStderr();
    void this.proc.exited.then((code) => {
      untrackChild(this.proc);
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
    const reader = new MessageReader();
    try {
      for await (const chunk of this.proc.stdout) {
        for (const message of reader.push(chunk)) this.onMessage(message);
      }
    } catch {
      // stream fechado com o processo: o `exited` rejeita o que estiver pendente
    }
  }

  private async readStderr(): Promise<void> {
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

  private onMessage(message: Record<string, unknown>): void {
    const id = message.id;
    if (typeof message.method === "string") {
      if (id === undefined || id === null) {
        this.onNotification(message.method, message.params);
        return;
      }
      void this.write(this.replyTo(message.method, id, message.params)).catch(() => undefined);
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

  /**
   * Pedidos do servidor ao cliente: configuração vazia, registro de capacidade e progresso
   * aceitos sem efeito (servidores reais travam sem resposta); o resto recebe "não suportado".
   */
  private replyTo(method: string, id: unknown, params: unknown): Record<string, unknown> {
    if (method === "workspace/configuration") {
      const items = asRecord(params).items;
      return { jsonrpc: "2.0", id, result: (Array.isArray(items) ? items : []).map(() => null) };
    }
    if (
      method === "client/registerCapability" ||
      method === "client/unregisterCapability" ||
      method === "window/workDoneProgress/create" ||
      method === "window/showMessageRequest"
    ) {
      return { jsonrpc: "2.0", id, result: null };
    }
    return { jsonrpc: "2.0", id, error: { code: -32601, message: "method not supported" } };
  }

  private async write(message: Record<string, unknown>): Promise<void> {
    if (this.exitReason) throw new Error(this.exitReason);
    this.proc.stdin.write(encodeMessage(message));
    await this.proc.stdin.flush();
  }

  request(method: string, params: unknown, opts: LspRequestOptions = {}): Promise<unknown> {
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
    untrackChild(this.proc);
  }
}

/** Fábrica do processo (costura de teste); padrão `LspConnection`. */
export type LspConnector = (
  config: LspServerConfig,
  cwd: string,
  onNotification: (method: string, params: unknown) => void,
) => LspConnection;

const defaultConnector: LspConnector = (config, cwd, onNotification) =>
  new LspConnection(config, cwd, onNotification);

interface DiagnosticWaiter {
  uri: string;
  resolve: (diagnostics: LspDiagnostic[] | undefined) => void;
}

interface OpenDocument {
  path: string;
  version: number;
  text: string;
  /** `mtimeMs:size` do arquivo quando o texto foi enviado; igual → o disco não mudou. */
  stamp: string;
}

/** O que a sincronização fez com um documento. */
type SyncResult = "opened" | "changed" | "same";

/** `mtimeMs:size` do arquivo; vazio quando ele não existe mais. */
function fileStamp(path: string): string {
  try {
    const st = statSync(path);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return "";
  }
}

/**
 * Um servidor declarado: sobe na primeira chamada (`initialize`/`initialized`), mantém os
 * documentos abertos (antes de cada chamada, todo documento aberto é comparado com o disco;
 * mudou → `didChange` com o texto inteiro, sumiu → `didClose`) e o último `publishDiagnostics`
 * por documento. Só pergunta depois de o servidor dar a partida por concluída (`awaitReady`).
 * Fechado, reabre na próxima chamada.
 */
export class LspServerHandle {
  private connection: LspConnection | undefined;
  private connecting: Promise<LspConnection> | undefined;
  private readonly documents = new Map<string, OpenDocument>();
  private readonly diagnostics = new Map<string, LspDiagnostic[]>();
  private waiters: DiagnosticWaiter[] = [];
  /** Tokens de `$/progress` com begin e sem end: o servidor está carregando ou indexando. */
  private readonly progress = new Set<string>();
  private progressListeners: Array<() => void> = [];
  /** Partida confirmada nesta conexão (janela de silêncio sem `$/progress` ativo). */
  private settled = false;
  readonly rootPath: string;
  readonly rootUri: string;

  constructor(
    readonly config: LspServerConfig,
    projectRoot: string,
    private readonly log: LspEventLog,
    private readonly connector: LspConnector = defaultConnector,
  ) {
    const declared = config.rootUri;
    if (declared?.startsWith("file:")) {
      this.rootUri = declared;
      this.rootPath = fileURLToPath(declared);
    } else {
      this.rootPath = declared
        ? isAbsolute(declared)
          ? declared
          : resolvePath(projectRoot, declared)
        : projectRoot;
      this.rootUri = pathToFileURL(this.rootPath).href;
    }
  }

  get timeoutMs(): number {
    return Math.round(this.config.timeoutS * 1000);
  }

  get readyTimeoutMs(): number {
    return Math.round((this.config.readyTimeoutS ?? DEFAULT_READY_TIMEOUT_S) * 1000);
  }

  private onNotification(method: string, params: unknown): void {
    if (method === "$/progress") {
      this.onProgress(params);
      return;
    }
    if (method !== "textDocument/publishDiagnostics") return;
    const p = asRecord(params);
    const uri = String(p.uri ?? "");
    const list = (Array.isArray(p.diagnostics) ? p.diagnostics : []) as LspDiagnostic[];
    this.diagnostics.set(uri, list);
    const ready = this.waiters.filter((w) => w.uri === uri);
    this.waiters = this.waiters.filter((w) => w.uri !== uri);
    for (const w of ready) w.resolve(list);
  }

  private onProgress(params: unknown): void {
    const p = asRecord(params);
    const token = String(p.token ?? "");
    const kind = asRecord(p.value).kind;
    if (kind === "begin") this.progress.add(token);
    else if (kind === "end") this.progress.delete(token);
    else return;
    this.wakeProgressListeners();
  }

  private wakeProgressListeners(): void {
    const listeners = this.progressListeners;
    this.progressListeners = [];
    for (const fn of listeners) fn();
  }

  /** Próximo begin/end de `$/progress` dentro de `ms`; `false` quando o prazo passa sem nenhum. */
  private nextProgress(ms: number, signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) return Promise.reject(new Error("cancelado"));
    return new Promise<boolean>((resolve, reject) => {
      const finish = (outcome: boolean | Error): void => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        this.progressListeners = this.progressListeners.filter((l) => l !== listener);
        if (outcome instanceof Error) reject(outcome);
        else resolve(outcome);
      };
      const listener = (): void => finish(true);
      const onAbort = (): void => finish(new Error("cancelado"));
      const timer = setTimeout(() => finish(false), Math.max(0, ms));
      this.progressListeners.push(listener);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  /**
   * SPEC-0017 §9, defeito 1: nenhuma requisição sai enquanto o servidor anuncia carregamento
   * (`$/progress` begin sem end). Na partida, a prontidão só é dada depois de uma janela de
   * silêncio (`progressGraceMs`) sem progresso ativo, porque o begin chega depois do 1º
   * `didOpen`. Sem confirmação dentro do teto (`readyTimeoutS`, ou o prazo do run se menor),
   * lança `LspNotReadyError` em vez de deixar sair uma resposta possivelmente parcial.
   */
  private async awaitReady(opts: LspRequestOptions): Promise<void> {
    const started = Date.now();
    const deadline =
      started + Math.min(this.readyTimeoutMs, opts.timeoutMs ?? Number.POSITIVE_INFINITY);
    const grace = this.config.progressGraceMs ?? DEFAULT_PROGRESS_GRACE_MS;
    for (;;) {
      const left = deadline - Date.now();
      if (this.progress.size === 0) {
        if (this.settled || grace <= 0 || left <= 0) {
          this.settled = true;
          return;
        }
        const event = await this.nextProgress(Math.min(grace, left), opts.signal);
        if (!event && this.progress.size === 0) {
          this.settled = true;
          return;
        }
        continue;
      }
      if (left <= 0) break;
      await this.nextProgress(left, opts.signal);
    }
    this.log.emit("lsp_server_not_ready", {
      server: this.config.name,
      waited_ms: Date.now() - started,
      progress: [...this.progress],
    });
    throw new LspNotReadyError();
  }

  private open(): Promise<LspConnection> {
    if (this.connection?.dead) this.close();
    if (this.connection) return Promise.resolve(this.connection);
    this.connecting ??= (async () => {
      let connection: LspConnection;
      try {
        connection = this.connector(this.config, this.rootPath, (m, p) =>
          this.onNotification(m, p),
        );
      } catch (e) {
        throw this.failed(e);
      }
      this.log.emit("lsp_server_started", { server: this.config.name, pid: connection.pid });
      try {
        await connection.request(
          "initialize",
          {
            processId: process.pid,
            clientInfo: { name: "hx", version: "0" },
            rootUri: this.rootUri,
            rootPath: this.rootPath,
            workspaceFolders: [{ uri: this.rootUri, name: this.config.name }],
            ...(this.config.initializationOptions
              ? { initializationOptions: this.config.initializationOptions }
              : {}),
            capabilities: {
              // §9: sem isto o servidor não anuncia o carregamento do projeto.
              window: { workDoneProgress: true },
              workspace: { configuration: true, workspaceFolders: true },
              textDocument: {
                synchronization: { dynamicRegistration: false, didSave: false },
                definition: { linkSupport: true },
                references: {},
                hover: { contentFormat: ["markdown", "plaintext"] },
                publishDiagnostics: { relatedInformation: false },
              },
            },
          },
          { timeoutMs: this.timeoutMs },
        );
        await connection.notify("initialized", {});
      } catch (e) {
        connection.close();
        throw this.failed(e);
      }
      this.connection = connection;
      return connection;
    })().finally(() => {
      this.connecting = undefined;
    });
    return this.connecting;
  }

  private failed(e: unknown): Error {
    const error = new Error(explainStartFailure(e instanceof Error ? e.message : String(e)));
    this.log.emit("lsp_server_failed", { server: this.config.name, error: error.message });
    return error;
  }

  /** Abre ou atualiza o documento no servidor com `text` (sincronização completa). */
  private async sync(connection: LspConnection, path: string, text: string): Promise<SyncResult> {
    const uri = pathToFileURL(path).href;
    const doc = this.documents.get(uri);
    const stamp = fileStamp(path);
    if (!doc) {
      this.documents.set(uri, { path, version: 1, text, stamp });
      await connection.notify("textDocument/didOpen", {
        textDocument: { uri, languageId: languageIdFor(fileExtension(path)), version: 1, text },
      });
      return "opened";
    }
    doc.stamp = stamp;
    if (doc.text === text) return "same";
    doc.version += 1;
    doc.text = text;
    await connection.notify("textDocument/didChange", {
      textDocument: { uri, version: doc.version },
      contentChanges: [{ text }],
    });
    return "changed";
  }

  /**
   * SPEC-0017 §9, defeito 2: antes de cada chamada, todo documento já aberto é comparado com o
   * disco (`mtime`+tamanho, depois o texto) e reenviado se mudou; o consultado vai com `text`.
   * Texto de documento aberto mudou → o cache de diagnósticos inteiro cai, porque a mudança de
   * um arquivo muda o diagnóstico dos que dependem dele.
   */
  private async syncAll(
    connection: LspConnection,
    path: string,
    text: string,
  ): Promise<SyncResult> {
    const currentUri = pathToFileURL(path).href;
    let anyChanged = false;
    for (const [uri, doc] of [...this.documents]) {
      if (uri === currentUri) continue;
      const stamp = fileStamp(doc.path);
      if (stamp === doc.stamp) continue;
      if (!stamp) {
        this.documents.delete(uri);
        await connection.notify("textDocument/didClose", { textDocument: { uri } });
        anyChanged = true;
        continue;
      }
      let disk: string;
      try {
        disk = await readFile(doc.path, "utf8");
      } catch {
        continue; // sumiu entre o stat e a leitura: a próxima chamada fecha o documento
      }
      if ((await this.sync(connection, doc.path, disk)) === "changed") anyChanged = true;
    }
    const current = await this.sync(connection, path, text);
    if (anyChanged || current === "changed") this.diagnostics.clear();
    return current;
  }

  /** Prazo que sobra da requisição: o menor entre `timeoutS` e o prazo do run, desde `started`. */
  private remainingMs(opts: LspRequestOptions, started: number): number {
    const budget = Math.min(this.timeoutMs, opts.timeoutMs ?? Number.POSITIVE_INFINITY);
    return Math.max(1, budget - (Date.now() - started));
  }

  /** Opções da espera de prontidão: o prazo do run que sobra (a espera não passa dele). */
  private waitOpts(opts: LspRequestOptions, started: number): LspRequestOptions {
    return {
      ...(opts.signal ? { signal: opts.signal } : {}),
      ...(opts.timeoutMs !== undefined
        ? { timeoutMs: Math.max(0, opts.timeoutMs - (Date.now() - started)) }
        : {}),
    };
  }

  /** Requisição posicional (`definition`, `references`, `hover`) sobre o texto atual do arquivo. */
  async positional(
    method: "textDocument/definition" | "textDocument/references" | "textDocument/hover",
    path: string,
    text: string,
    position: LspPosition,
    opts: LspRequestOptions = {},
  ): Promise<unknown> {
    const started = Date.now();
    const connection = await this.open();
    await this.syncAll(connection, path, text);
    await this.awaitReady(this.waitOpts(opts, started));
    const params: Record<string, unknown> = {
      textDocument: { uri: pathToFileURL(path).href },
      position,
      ...(method === "textDocument/references" ? { context: { includeDeclaration: true } } : {}),
    };
    return connection.request(method, params, {
      timeoutMs: this.remainingMs(opts, started),
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
  }

  /**
   * Diagnósticos correntes do arquivo: com texto novo (abertura ou mudança dele ou de outro
   * documento aberto), espera o próximo `publishDiagnostics` até o teto; sem mudança, o último
   * publicado. `undefined` = o servidor não publicou nada para o arquivo dentro do teto.
   */
  async fileDiagnostics(
    path: string,
    text: string,
    opts: LspRequestOptions = {},
  ): Promise<LspDiagnostic[] | undefined> {
    const started = Date.now();
    const connection = await this.open();
    const uri = pathToFileURL(path).href;
    // A espera é registrada antes do `didOpen` (a publicação pode chegar antes do `await`); o
    // teto dela só corre depois da prontidão, que tem o seu (`readyTimeoutS`).
    let timer: ReturnType<typeof setTimeout> | undefined;
    let waiter: DiagnosticWaiter | undefined;
    let expire: () => void = () => undefined;
    const next = new Promise<LspDiagnostic[] | undefined>((resolve) => {
      expire = () => resolve(undefined);
      waiter = { uri, resolve };
      this.waiters.push(waiter);
      opts.signal?.addEventListener("abort", expire, { once: true });
    });
    try {
      const current = await this.syncAll(connection, path, text);
      await this.awaitReady(this.waitOpts(opts, started));
      if (current === "same" && this.diagnostics.has(uri)) return this.diagnostics.get(uri);
      timer = setTimeout(expire, this.remainingMs(opts, started));
      return (await next) ?? this.diagnostics.get(uri);
    } finally {
      if (timer) clearTimeout(timer);
      this.waiters = this.waiters.filter((w) => w !== waiter);
    }
  }

  close(): void {
    this.connection?.close();
    this.connection = undefined;
    // Processo novo não conhece os documentos do anterior.
    this.documents.clear();
    this.diagnostics.clear();
    for (const w of this.waiters) w.resolve(undefined);
    this.waiters = [];
    this.progress.clear();
    this.settled = false;
    this.wakeProgressListeners();
  }
}

/** Servidores LSP de um run (`[[lsp.servers]]`), mantidos pelo `Orchestrator` (`lspHub`). */
export class LspHub {
  readonly servers: LspServerHandle[];
  private unsubscribe: () => void = () => undefined;

  constructor(
    configs: readonly LspServerConfig[],
    opts: { log: LspEventLog; root: string; connector?: LspConnector },
  ) {
    this.servers = configs.map((c) => new LspServerHandle(c, opts.root, opts.log, opts.connector));
    if (this.servers.length && opts.log.subscribe) {
      this.unsubscribe = opts.log.subscribe((rec) => {
        if (RUN_END_EVENTS.has(String(rec.kind))) this.close();
      });
    }
  }

  /** Servidor que cobre o arquivo, sem subir processo nenhum. */
  serverFor(file: string): LspServerHandle | undefined {
    const config = serverFor(
      this.servers.map((s) => s.config),
      file,
    );
    return this.servers.find((s) => s.config === config);
  }

  /** Mata os processos; uma chamada posterior reabre o servidor. */
  close(): void {
    for (const server of this.servers) server.close();
  }

  /** Fecha e deixa de ouvir o fim do run. */
  dispose(): void {
    this.unsubscribe();
    this.close();
  }
}

/**
 * SPEC-0017 D8/C9: um aviso por `[[lsp.servers]].command` que não está no `PATH` do filho (o
 * `env` declarado pode trocar o `PATH`). Aviso, não erro: o binário é do projeto, como o ai-jail.
 */
export function missingLspCommands(
  servers: readonly LspServerConfig[],
  parent: Record<string, string | undefined> = process.env,
): string[] {
  return servers
    .filter((s) => Bun.which(s.command, { PATH: childEnv(s.env, parent).PATH ?? "" }) === null)
    .map(
      (s) =>
        `[[lsp.servers]] '${s.name}': comando '${s.command}' não encontrado no PATH — instale o language server ou corrija command; as ferramentas lsp_* para ${s.languages.join(", ")} devolvem ERROR até lá`,
    );
}
