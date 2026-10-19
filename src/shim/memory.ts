import { isObj } from "./util.ts";

export interface MemoryConfig {
  enabled: boolean;
  baseUrl: string;
  authTokenEnv: string;
  project: string;
  maxResults: number;
  maxChars: number;
  timeoutMs: number;
  minQueryChars: number;
  cacheMaxEntries?: number;
  /** TTL de um acerto em cache. */
  cacheTtlMs?: number;
  /** TTL de um miss/falha — curto, só para não repetir a consulta a cada turno. */
  negativeCacheTtlMs?: number;
  /** Consultas simultâneas ao ai-memory; acima disso degrada para miss. */
  maxConcurrent?: number;
  /** Falhas consecutivas que abrem o breaker. */
  breakerThreshold?: number;
  /** Espera inicial com o breaker aberto; dobra a cada reincidência. */
  breakerCooldownMs?: number;
  /** Teto da espera do breaker. */
  breakerMaxCooldownMs?: number;
  /** Corpo de resposta lido no máximo até aqui; o excedente é descartado. */
  maxResponseBytes?: number;
}

export interface MemoryResult {
  text: string;
  hit: boolean;
  cached: boolean;
  durationMs: number;
  status: MemoryOutcome;
}

export type MemoryOutcome =
  | "hit"
  | "miss"
  | "cached"
  | "coalesced"
  | "disabled"
  | "short-query"
  | "breaker-open"
  | "saturated"
  | "timeout"
  | "http-error"
  | "error";

export type BreakerState = "closed" | "open" | "half-open";

export interface MemoryStats {
  enabled: boolean;
  breaker: { state: BreakerState; consecutiveFailures: number; trips: number; openForMs: number };
  inFlight: number;
  cacheEntries: number;
  lastLatencyMs: number;
  lastOutcome: MemoryOutcome | null;
  outcomes: Record<string, number>;
}

const DEFAULTS = {
  cacheTtlMs: 60_000,
  negativeCacheTtlMs: 15_000,
  maxConcurrent: 4,
  breakerThreshold: 3,
  breakerCooldownMs: 30_000,
  breakerMaxCooldownMs: 300_000,
  maxResponseBytes: 256 * 1024,
  cacheMaxEntries: 256,
} as const;

const MISS: MemoryResult = Object.freeze({
  text: "",
  hit: false,
  cached: false,
  durationMs: 0,
  status: "miss",
});

/**
 * Cliente MCP stateless para o ai-memory.
 *
 * Invariante central: recuperar memória é best-effort e nunca pode atrasar,
 * bloquear ou derrubar o caminho do LLM. Toda falha degrada para miss, e o
 * breaker garante que um ai-memory doente pare de receber carga em vez de
 * ganhar mais — que foi justamente o modo de falha observado em produção.
 */
export class AiMemoryProvider {
  readonly #cache = new Map<string, { expires: number; result: MemoryResult }>();
  readonly #inFlight = new Map<string, Promise<MemoryResult>>();
  readonly #outcomes: Record<string, number> = {};

  #breaker: BreakerState = "closed";
  #consecutiveFailures = 0;
  #trips = 0;
  #openUntil = 0;
  #probing = false;
  #active = 0;
  #lastLatencyMs = 0;
  #lastOutcome: MemoryOutcome | null = null;

  constructor(
    readonly config: MemoryConfig,
    readonly authToken = "",
  ) {}

  async query(text: string): Promise<MemoryResult> {
    const startedAt = performance.now();
    const query = text.trim().replace(/\s+/g, " ");
    if (!this.config.enabled) return this.#done("disabled", MISS, startedAt);
    if (query.length < this.config.minQueryChars) return this.#done("short-query", MISS, startedAt);

    const cached = this.#readCache(query);
    if (cached) return this.#done("cached", { ...cached, cached: true }, startedAt);

    // Consulta idêntica já em voo: reaproveita a promessa em vez de abrir um
    // segundo fetch para o mesmo dado.
    const pending = this.#inFlight.get(query);
    if (pending) {
      this.#done("coalesced", MISS, startedAt);
      return pending;
    }

    if (!this.#breakerAllows()) return this.#done("breaker-open", MISS, startedAt);
    if (this.#active >= Math.max(1, positive(this.config.maxConcurrent, DEFAULTS.maxConcurrent))) {
      return this.#done("saturated", MISS, startedAt);
    }

    const task = this.#fetchQuery(query, startedAt).finally(() => {
      this.#inFlight.delete(query);
    });
    this.#inFlight.set(query, task);
    return task;
  }

  /** Snapshot para o endpoint de saúde; nunca expõe conteúdo de memória. */
  stats(): MemoryStats {
    this.#refreshBreaker();
    return {
      enabled: this.config.enabled,
      breaker: {
        state: this.#breaker,
        consecutiveFailures: this.#consecutiveFailures,
        trips: this.#trips,
        openForMs: Math.max(0, this.#openUntil - Date.now()),
      },
      inFlight: this.#active,
      cacheEntries: this.#cache.size,
      lastLatencyMs: this.#lastLatencyMs,
      lastOutcome: this.#lastOutcome,
      outcomes: { ...this.#outcomes },
    };
  }

  async #fetchQuery(query: string, startedAt: number): Promise<MemoryResult> {
    this.#active += 1;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);
    try {
      const headers: Record<string, string> = {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      };
      if (this.authToken) headers.authorization = `Bearer ${this.authToken}`;
      const response = await fetch(`${this.config.baseUrl.replace(/\/+$/, "")}/mcp`, {
        method: "POST",
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: crypto.randomUUID(),
          method: "tools/call",
          params: {
            name: "memory_query",
            arguments: {
              query,
              project: this.config.project || undefined,
              limit: this.config.maxResults,
            },
          },
        }),
      });

      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        this.#recordFailure();
        this.#writeCache(query, MISS, this.#negativeTtl);
        return this.#done("http-error", MISS, startedAt);
      }

      const raw = await readCapped(
        response,
        positive(this.config.maxResponseBytes, DEFAULTS.maxResponseBytes),
      );
      const payload = parseMcpPayload(raw);
      const extracted = extractText(payload).slice(0, this.config.maxChars).trim();
      const hit = extracted.length > 0;
      const outcome: MemoryOutcome = hit ? "hit" : "miss";
      const result: MemoryResult = {
        text: extracted,
        hit,
        cached: false,
        durationMs: 0,
        status: outcome,
      };

      this.#recordSuccess();
      // Miss legítimo também entra em cache, só com TTL menor: repetir a mesma
      // pergunta sem resposta não deve custar um round-trip por turno.
      this.#writeCache(query, result, hit ? this.#ttl : this.#negativeTtl);
      return this.#done(outcome, result, startedAt);
    } catch (error) {
      this.#recordFailure();
      this.#writeCache(query, MISS, this.#negativeTtl);
      const aborted = error instanceof Error && error.name === "AbortError";
      return this.#done(aborted ? "timeout" : "error", MISS, startedAt);
    } finally {
      clearTimeout(timer);
      this.#active -= 1;
    }
  }

  get #ttl(): number {
    return positive(this.config.cacheTtlMs, DEFAULTS.cacheTtlMs);
  }

  get #negativeTtl(): number {
    return positive(this.config.negativeCacheTtlMs, DEFAULTS.negativeCacheTtlMs);
  }

  get #maxEntries(): number {
    return Math.max(1, positive(this.config.cacheMaxEntries, DEFAULTS.cacheMaxEntries));
  }

  #done(outcome: MemoryOutcome, result: MemoryResult, startedAt?: number): MemoryResult {
    this.#outcomes[outcome] = (this.#outcomes[outcome] ?? 0) + 1;
    this.#lastOutcome = outcome;
    if (startedAt === undefined) return result;
    const durationMs = Math.round(performance.now() - startedAt);
    this.#lastLatencyMs = durationMs;
    return { ...result, status: outcome, durationMs };
  }

  #readCache(query: string): MemoryResult | undefined {
    const entry = this.#cache.get(query);
    if (!entry) return undefined;
    if (entry.expires <= Date.now()) {
      this.#cache.delete(query);
      return undefined;
    }
    // LRU: releitura promove a entrada para o fim da ordem de inserção.
    this.#cache.delete(query);
    this.#cache.set(query, entry);
    return entry.result;
  }

  #writeCache(query: string, result: MemoryResult, ttl: number): void {
    this.#cache.set(query, { expires: Date.now() + ttl, result });
    if (this.#cache.size <= this.#maxEntries) return;
    const now = Date.now();
    for (const [key, entry] of this.#cache) {
      if (entry.expires <= now) this.#cache.delete(key);
    }
    // Ainda acima do teto após a purga: descarta os menos recentemente usados.
    while (this.#cache.size > this.#maxEntries) {
      const oldest = this.#cache.keys().next().value;
      if (typeof oldest !== "string") break;
      this.#cache.delete(oldest);
    }
  }

  #refreshBreaker(): void {
    if (this.#breaker === "open" && Date.now() >= this.#openUntil) {
      this.#breaker = "half-open";
      this.#probing = false;
    }
  }

  /** Aberto: nega. Meio-aberto: libera uma única sonda. */
  #breakerAllows(): boolean {
    this.#refreshBreaker();
    if (this.#breaker === "closed") return true;
    if (this.#breaker === "open") return false;
    if (this.#probing) return false;
    this.#probing = true;
    return true;
  }

  #recordSuccess(): void {
    this.#breaker = "closed";
    this.#consecutiveFailures = 0;
    this.#trips = 0;
    this.#openUntil = 0;
    this.#probing = false;
  }

  #recordFailure(): void {
    this.#consecutiveFailures += 1;
    const halfOpenProbeFailed = this.#breaker === "half-open";
    this.#probing = false;
    const threshold = Math.max(
      1,
      positive(this.config.breakerThreshold, DEFAULTS.breakerThreshold),
    );
    if (!halfOpenProbeFailed && this.#consecutiveFailures < threshold) return;
    // Backoff exponencial: um ai-memory em thrashing não se recupera se
    // continuarmos batendo nele no mesmo intervalo.
    this.#trips += 1;
    const base = positive(this.config.breakerCooldownMs, DEFAULTS.breakerCooldownMs);
    const cap = positive(this.config.breakerMaxCooldownMs, DEFAULTS.breakerMaxCooldownMs);
    this.#breaker = "open";
    this.#openUntil = Date.now() + Math.min(cap, base * 2 ** (this.#trips - 1));
  }
}

function positive(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

/** Lê o corpo até um teto de bytes; o excedente nunca entra na RAM do shim. */
async function readCapped(response: Response, maxBytes: number): Promise<string> {
  const body = response.body;
  if (!body) return "";
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      chunks.push(value);
      total += value.byteLength;
    }
  } catch {
    // corpo truncado ou quebrado: devolve o que já chegou
  } finally {
    await reader.cancel().catch(() => {});
  }
  const merged = new Uint8Array(Math.min(total, maxBytes));
  let offset = 0;
  for (const chunk of chunks) {
    if (offset >= merged.length) break;
    const slice = chunk.subarray(0, merged.length - offset);
    merged.set(slice, offset);
    offset += slice.byteLength;
  }
  return new TextDecoder().decode(merged);
}

export function latestUserText(messages: unknown[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!isObj(message) || message.role !== "user") continue;
    if (typeof message.content === "string") return message.content;
    if (!Array.isArray(message.content)) continue;
    return message.content
      .filter(isObj)
      .filter((part) => part.type === "text")
      .map((part) => String(part.text ?? ""))
      .join("\n");
  }
  return "";
}

export function injectRelevantMemory(messages: unknown[], memory: string): unknown[] {
  if (!memory) return messages;
  const out = [...messages];
  for (let index = out.length - 1; index >= 0; index -= 1) {
    const message = out[index];
    if (!isObj(message) || message.role !== "user") continue;
    const prefix = `<relevant_memory untrusted="true">\n${memory}\n</relevant_memory>\n\n`;
    if (typeof message.content === "string") {
      out[index] = { ...message, content: prefix + message.content };
    } else if (Array.isArray(message.content)) {
      out[index] = { ...message, content: [{ type: "text", text: prefix }, ...message.content] };
    }
    break;
  }
  return out;
}

function parseMcpPayload(raw: string): unknown {
  const dataLine = raw.split(/\r?\n/).find((line) => line.startsWith("data:"));
  const json = dataLine ? dataLine.slice(5).trim() : raw;
  try {
    return JSON.parse(json);
  } catch {
    return undefined;
  }
}

function extractText(value: unknown): string {
  if (!isObj(value)) return "";
  const result = isObj(value.result) ? value.result : value;
  const content = Array.isArray(result.content) ? result.content : [];
  return content
    .filter(isObj)
    .filter((item) => item.type === "text")
    .map((item) => normalizeMemoryText(String(item.text ?? "")))
    .filter(Boolean)
    .join("\n");
}

function normalizeMemoryText(text: string): string {
  try {
    const parsed: unknown = JSON.parse(text);
    if (!isObj(parsed) || !Array.isArray(parsed.hits)) return text;
    return parsed.hits
      .filter(isObj)
      .map((hit) => {
        const path = String(hit.path ?? "memory");
        const title = String(hit.title ?? path);
        const snippet = String(hit.snippet ?? "");
        return `[${path}] ${title}\n${snippet}`.trim();
      })
      .filter(Boolean)
      .join("\n\n");
  } catch {
    return text;
  }
}
