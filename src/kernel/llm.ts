// paridade: reference/harness/kernel/llm.py
import { createHash } from "node:crypto";
import type { Usage } from "./budget.ts";
import {
  exhaustedProviderOf,
  loginExpired,
  providerQuotaExhausted,
  quotaExhausted,
  reloginCommand,
  resetSeconds,
} from "./cooldown.ts";
import { DEFAULT_LLM_BASE_URL, endpointName } from "./endpoint.ts";
import { nextFallback } from "./fallback.ts";
import { FamilyGuard, type FamilyGuardMode } from "./model-family.ts";
import { DEFAULT_MAIN_MODEL, type ModelPrice, costFor, priceFor } from "./models.ts";
import { type SystemPlacement, systemInlineFor, wireMessages } from "./prompt-cache.ts";
import { providerFor } from "./quota.ts";
import { TapeMismatch, type Transport, transportFromEnv } from "./tape.ts";
export { providerFor };

/**
 * Id de trace W3C (32 hex) derivado do runId — mesmo algoritmo do
 * `createTraceId(seed)` do @langfuse/tracing (sha256, primeiros 32 hex), sem
 * puxar o SDK para o núcleo. O shim recebe este id em `X-Langfuse-Trace-Id` e o
 * LangfuseExporter abre o trace raiz com ele: as duas pontas caem no mesmo trace.
 */
export function langfuseTraceId(runId: string): string {
  return createHash("sha256").update(runId).digest("hex").slice(0, 32);
}

/**
 * Texto de um `LLMError` nas duas línguas (`.ai/PROMPTING.md`): `model` em inglês vira o
 * `message` (o que um modelo pai lê num resultado de ferramenta); `operator` em pt-BR é o que o
 * operador lê em eventos, relatório e CLI.
 */
export interface LLMErrorText {
  model: string;
  operator: string;
}

export class LLMError extends Error {
  /** Texto para o operador (pt-BR); `message` é o texto para o modelo (inglês). */
  readonly operatorMessage: string;
  constructor(
    message: string | LLMErrorText,
    /** Status HTTP do proxy, quando houve resposta (429 = cooldown/rate limit). */
    readonly status: number | null = null,
    /** Falha transitória: a cadeia de fallback ainda pode tentar outro modelo. */
    readonly fallbackable = false,
    /** O proxy não conhece o modelo (`model_not_found`): fica fora da cadeia por um tempo. */
    readonly unavailable = false,
    /** Cota esgotada com o reset dito pelo proxy (`reset_seconds`, `Resets in …`), em ms. */
    readonly resetMs: number | null = null,
    /**
     * 429 de cota da conta no provedor (reset dito ou provedor nomeado, `providerQuotaExhausted`):
     * esfria todos os modelos do mesmo provedor. `proxyProvider` é o nome que o proxy deu, se deu.
     */
    readonly providerExhausted: { proxyProvider: string | null } | null = null,
  ) {
    super(typeof message === "string" ? message : message.model);
    this.operatorMessage = typeof message === "string" ? message : message.operator;
    this.name = "LLMError";
  }
}

/** Texto de um erro para o operador: o pt-BR do `LLMError`, senão a mensagem do erro. */
export function operatorText(e: unknown): string {
  if (e instanceof LLMError) return e.operatorMessage;
  return e instanceof Error ? e.message : String(e);
}

/** SPEC-0015 I1: parte de conteúdo multimodal no dialeto OpenAI (`image_url` leva um data URL).
 *  `cache_control` só aparece no fio, posto por `wireMessages` (SPEC-0013 Q41.3). */
export type ContentPart =
  | { type: "text"; text: string; cache_control?: { type: "ephemeral" } }
  | { type: "image_url"; image_url: { url: string } };

/** Texto puro, ausente (turno só de tool_calls) ou partes (texto + imagens, SPEC-0015 I1). */
export type MessageContent = string | null | ContentPart[];

export interface Message {
  role: string;
  content: MessageContent;
  [k: string]: unknown;
}

/**
 * Texto de um conteúdo de mensagem (SPEC-0015 I1): string como está; partes viram o texto
 * delas concatenado, com `[image]` no lugar de cada imagem. Para estimativas, compactação e
 * exibição — nunca para o corpo enviado ao modelo.
 */
export function contentText(content: MessageContent | undefined): string {
  if (content == null) return "";
  if (typeof content === "string") return content;
  return content.map((p) => (p.type === "text" ? p.text : "[image]")).join("\n");
}

export interface ToolSchema {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface LLMReply {
  content: string | null;
  toolCalls: ToolCall[];
  raw: unknown;
  usage: Usage;
  provider: string | null;
  /** Modelo que respondeu de fato — difere do pedido quando houve fallback. */
  model?: string;
  /** Modelo pedido ao `complete` (SPEC-0013 Q54); difere de `model` só com fallback. */
  requestedModel?: string;
  /** Do envio da 1ª tentativa ao fim da resposta (corpo do streaming incluso), em ms. */
  durationMs?: number;
  /** ADR-0030: juiz servido pela família do implementador (`family_guard` `prefer` ou `model`). */
  familyDegraded?: boolean;
  /** `finish_reason` do provedor (`stop`, `length`, `tool_calls`…); null se ausente (Q17).
   * Opcional para não quebrar fakes; o LLMClient sempre preenche. */
  finishReason?: string | null;
  /** ADR-0042: `reasoning_effort` enviado ao modelo que respondeu; null = padrão do provedor. */
  effort?: string | null;
}

export interface TraceContext {
  runId: string;
  /** Sessão interativa (`openSession`): a trace passa a ser a da sessão. */
  sessionId?: string;
  agent: string;
  iteration: number;
}

/** Eventos do cliente (`llm_retry`, `cost_unknown`) — quem cria liga ao EventLog. */
export type LLMEventSink = (type: string, data: Record<string, unknown>) => void;

/**
 * SPEC-0014 G5 (D6): cabeçalhos de autenticação do provedor. `authHeader` é `"bearer"` (padrão:
 * `Authorization: Bearer <chave>`) ou o nome de um cabeçalho que leva a chave crua (`x-api-key`).
 * Chave vazia não envia cabeçalho de autenticação nenhum (antes saía `Bearer ` vazio). Os
 * `extra` vão sempre e nunca sobrescrevem o de autenticação.
 */
export function authHeaders(
  apiKey: string,
  authHeader = "bearer",
  extra: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const out: Record<string, string> = { ...extra };
  if (!apiKey) return out;
  const name = authHeader.toLowerCase();
  if (name === "bearer" || name === "authorization") out.Authorization = `Bearer ${apiKey}`;
  else out[name] = apiKey;
  return out;
}

export interface LLMClientOpts {
  baseUrl?: string;
  apiKey?: string;
  /** SPEC-0014 G5: `"bearer"` (padrão) ou nome do cabeçalho que leva a chave (`x-api-key`). */
  authHeader?: string;
  /** SPEC-0014 G5: cabeçalhos fixos enviados em toda chamada (`[llm].extra_headers`). */
  extraHeaders?: Record<string, string>;
  /** `[llm].system_in_first_message`: sistema dentro da 1ª mensagem de usuário (Claude). */
  systemInFirstMessage?: SystemPlacement;
  defaultModel?: string;
  /** Sobrescreve o catálogo datado de `models.ts` por modelo. */
  prices?: Record<string, ModelPrice>;
  quotaMap?: Record<string, string>;
  /** Modelo → alternativas tentadas em ordem quando o proxy devolve 429/5xx.
   *  Uma lista simples vale para o defaultModel. */
  fallbackModels?: string[] | Record<string, string[]>;
  temperature?: number;
  /** ADR-0042: `[model_effort]` — glob no id do modelo → `reasoning_effort` (ordem do arquivo). */
  modelEffort?: Record<string, string>;
  /** Sem streaming: teto total da chamada. Com streaming: inatividade entre chunks. */
  timeout?: number;
  /** Tentativas por modelo em 502/503/504 antes do fallback (padrão 3). */
  retries?: number;
  onEvent?: LLMEventSink;
  /** Espera do backoff — injetável para relógio falso nos testes. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Seam de transporte (SPEC-0013 Q13). Padrão: fita de `HX_REPLAY`/`HX_RECORD`, senão `fetch`. */
  transport?: Transport;
  /** Relógio (ms) — injetável para a memória de modelo indisponível nos testes. */
  now?: () => number;
  /** ADR-0030: agentes (nome do perfil, `trace.agent`) que evitam a família do implementador. */
  avoidFamilyAgents?: Iterable<string>;
  /** ADR-0030: `[model_families]` — glob no id → família; vence o prefixo do id. */
  modelFamilies?: Record<string, string>;
  /**
   * ADR-0030 (emenda 2026-10-09): `strict` (padrão do cliente) falha fechado sem outra família;
   * `prefer` (padrão da config) degrada para a família do implementador, com outro modelo;
   * `model` (emenda 2026-10-14) segue a cadeia e recusa só os modelos do implementador.
   */
  familyGuard?: FamilyGuardMode;
}

interface RawChoice {
  message?: { content?: string | null; tool_calls?: RawToolCall[] };
  delta?: { content?: string | null; tool_calls?: RawToolCall[] };
  finish_reason?: string | null;
}
interface RawToolCall {
  index?: number;
  id?: string;
  function?: { name?: string; arguments?: string };
}
interface RawUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_tokens_details?: {
    cached_tokens?: number;
    cache_creation_input_tokens?: number;
    /** CLIProxy (visto em 2026-10-07): a escrita de cache com estes dois nomes, mesmo valor. */
    cached_creation_tokens?: number;
    cache_write_tokens?: number;
  };
  /** Formato Anthropic repassado por gateways; ausente em OpenAI puro. */
  cache_creation_input_tokens?: number;
}

/** Tokens de cache de um `usage`: leitura (`cached_tokens`) e criação, ambos parte de `prompt_tokens`. */
function cacheTokens(usage: RawUsage | undefined): { read: number; created: number } {
  return {
    read: usage?.prompt_tokens_details?.cached_tokens ?? 0,
    created:
      usage?.cache_creation_input_tokens ??
      usage?.prompt_tokens_details?.cache_creation_input_tokens ??
      usage?.prompt_tokens_details?.cache_write_tokens ??
      usage?.prompt_tokens_details?.cached_creation_tokens ??
      0,
  };
}
interface RawPayload {
  choices?: RawChoice[];
  usage?: RawUsage;
}

const RETRY_STATUSES = new Set([502, 503, 504]);

/** 400/404 de "modelo não encontrado" (OpenAI `model_not_found`; CLIProxy "unknown provider for model"). */
export function modelUnavailable(status: number, detail: string): boolean {
  if (status !== 400 && status !== 404) return false;
  return /model_not_found|unknown provider for model|model .* (?:not found|does not exist)/i.test(
    detail,
  );
}
// 429 de cota esgotada (Codex `usage_limit_reached`, OpenAI `insufficient_quota`, CLIProxy
// `model_cooldown`, Gemini `RESOURCE_EXHAUSTED`): a cota da conta volta em horas ou dias, não em
// segundos como o cooldown por credencial (SPEC-0013 Q60). Fica fora da cadeia como o
// `model_not_found`, até o reset que o proxy diz (teto de 6 h); o 429 comum segue sem memória (A46).
// A regra mora em `cooldown.ts`, a mesma da sonda do `hx doctor`.
/**
 * 400 "stream_options can only be set if stream is true": o caminho do provedor no proxy (visto com
 * gpt-oss-120b-medium, 2026-10-05) converte o pedido em não-streaming e esquece o `stream_options`
 * que o hx mandou junto com `stream: true`. O modelo funciona; só o streaming falha.
 */
function streamUnsupported(status: number, detail: string): boolean {
  return status === 400 && /stream_options can only be set if stream is true/i.test(detail);
}
/**
 * 500 do CLIProxy ao desfazer o alias de nome de ferramenta que ele mesmo criou para o OAuth do
 * Claude (SPEC-0013 Q54.4): falha do proxy, não do pedido; a próxima amostra do modelo costuma
 * passar. Repete como 502/503/504.
 */
function proxyAliasFailure(status: number, detail: string): boolean {
  return status === 500 && /restore Claude OAuth (?:MCP )?tool/i.test(detail);
}
/**
 * Quanto tempo um modelo que deu `model_not_found` ou cota esgotada (Q60) fica fora da cadeia (Q54.2). O CLIProxy
 * recarrega o catálogo a cada 3 h; 15 min evita repedir a cada chamada sem prender o run
 * inteiro num fallback se o proxy voltar a servir o modelo.
 */
const UNAVAILABLE_TTL_MS = 15 * 60_000;
/**
 * Teto da memória de cota esgotada com reset conhecido: o proxy pode dizer 157 h, mas uma conta
 * nova ou recarregada no CLIProxy volta antes; 6 h por processo limita o custo de um reset errado.
 */
const QUOTA_TTL_CAP_MS = 6 * 3600_000;
const RETRY_CAP_MS = 60_000;
const BACKOFF_BASE_MS = 500;

/** Espera abortável: o cancelamento do run não fica preso no backoff. */
function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** `retry-after-ms` (ms) vence `retry-after` (segundos ou data HTTP). */
function retryAfterMs(h: Headers): number | null {
  const ms = Number(h.get("retry-after-ms"));
  if (h.get("retry-after-ms") !== null && Number.isFinite(ms) && ms >= 0) return ms;
  const ra = h.get("retry-after");
  if (ra === null) return null;
  const s = Number(ra);
  if (Number.isFinite(s) && s >= 0) return s * 1000;
  const at = Date.parse(ra);
  return Number.isNaN(at) ? null : Math.max(0, at - Date.now());
}

function httpMessage(status: number, detail: string, baseUrl: string, model: string): LLMErrorText {
  const en = `HTTP ${status} from the LLM endpoint: ${detail}`;
  const pt = `HTTP ${status} do endpoint de LLM: ${detail}`;
  if (loginExpired(status, detail)) {
    const cmd = reloginCommand(model);
    return {
      model: `${en} — the login of the account that serves ${model} expired in CLIProxy; the operator must run \`${cmd}\``,
      operator: `${pt} — o login da conta que serve ${model} venceu no CLIProxy: rode \`${cmd}\``,
    };
  }
  if (status === 401 || status === 403) {
    return {
      model: `${en} — the LLM endpoint (${baseUrl.replace(/\/+$/, "")}) refused the key; check the variable in [llm].api_key_env`,
      operator: `${pt} — ${endpointName(baseUrl)} recusou a chave: confira a variável de [llm].api_key_env`,
    };
  }
  return { model: en, operator: pt };
}

// decisão: ADR-0042
/** ADR-0042: valores aceitos em `[model_effort]` (o `reasoning_effort` do formato OpenAI). */
export const REASONING_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh"] as const;

/** ADR-0042: esforço do modelo — primeiro glob de `[model_effort]` que casa; null = padrão. */
export function effortFor(model: string, modelEffort: Record<string, string>): string | null {
  for (const [pattern, effort] of Object.entries(modelEffort)) {
    if (new Bun.Glob(pattern).match(model)) return effort;
  }
  return null;
}

export class LLMClient {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly authHeader: string;
  readonly extraHeaders: Readonly<Record<string, string>>;
  /** Sistema dentro da 1ª mensagem de usuário nos pedidos a Claude (`systemInlineFor`). */
  readonly inlineSystem: boolean;
  readonly defaultModel: string;
  readonly prices: Record<string, ModelPrice>;
  readonly quotaMap: Record<string, string>;
  readonly fallbackModels: Record<string, string[]>;
  readonly temperature: number;
  readonly modelEffort: Record<string, string>;
  readonly timeout: number;
  readonly retries: number;
  onEvent: LLMEventSink | null;
  readonly #sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  readonly #transport: Transport;
  /** Modelos sem preço já avisados — `cost_unknown` sai uma vez por cliente (run). */
  readonly #unpricedWarned = new Set<string>();
  readonly #now: () => number;
  /** Modelo → instante até o qual não é pedido de novo (deu `model_not_found` ou cota esgotada). */
  readonly #unavailableUntil = new Map<string, number>();
  /** Modelos lembrados cujo pulo já saiu em `model_cooldown_skip` nesta janela. */
  readonly #skipNoticed = new Set<string>();
  /** Provedor (`[quota]`) → instante até o qual nenhum modelo dele é pedido (429 de cota, I2). */
  readonly #providerUntil = new Map<string, number>();
  /**
   * I3 (auditoria de 2026-10-21): `model_family_blocked`/`model_family_degraded` saíam a cada
   * chamada (até 171 num run). Saem uma vez por (evento, agente, modelo) por cliente (run), como o
   * `cost_unknown`; guarda a última iteração vista da chave, e uma iteração que não avança (o loop
   * do agente recomeçou, como numa nova rodada de revisão) reabre o aviso — a revisão
   * (`runJudge`) lê o `model_family_degraded` de cada rodada.
   */
  readonly #familyNoticed = new Map<string, number>();
  /** Modelos cujo caminho no proxy recusou streaming (400 stream_options): vão sem stream daqui em diante. */
  readonly #noStream = new Set<string>();
  /** ADR-0030: guarda de diversidade de família dos juízes. */
  readonly #family: FamilyGuard;
  /** ADR-0030 (emenda 2026-10-09): `[models] family_guard`. */
  readonly familyGuard: FamilyGuardMode;

  constructor(opts: LLMClientOpts = {}) {
    this.baseUrl = (opts.baseUrl ?? DEFAULT_LLM_BASE_URL).replace(/\/+$/, "");
    this.apiKey = opts.apiKey ?? "";
    this.authHeader = opts.authHeader ?? "bearer";
    this.extraHeaders = opts.extraHeaders ?? {};
    this.inlineSystem = systemInlineFor(opts.systemInFirstMessage ?? "auto", this.baseUrl);
    this.defaultModel = opts.defaultModel ?? DEFAULT_MAIN_MODEL;
    this.prices = opts.prices ?? {};
    this.quotaMap = opts.quotaMap ?? {};
    this.fallbackModels = Array.isArray(opts.fallbackModels)
      ? { [this.defaultModel]: opts.fallbackModels }
      : (opts.fallbackModels ?? {});
    this.temperature = opts.temperature ?? 0;
    this.modelEffort = opts.modelEffort ?? {};
    this.timeout = opts.timeout ?? 180_000;
    this.retries = Math.max(1, opts.retries ?? 3);
    this.onEvent = opts.onEvent ?? null;
    this.#sleep = opts.sleep ?? abortableSleep;
    this.#transport = opts.transport ?? transportFromEnv() ?? fetch;
    this.#now = opts.now ?? Date.now;
    this.#family = new FamilyGuard(opts.avoidFamilyAgents ?? [], opts.modelFamilies ?? {});
    this.familyGuard = opts.familyGuard ?? "strict";
  }

  /**
   * Cadeia de modelos: cada um tenta via `#callModel`; falha transitória
   * (429, 5xx esgotado, conexão/timeout) segue para o próximo fallback ainda
   * não tentado — `attempted` impede ciclo (a → b → a). Qualquer outro erro, ou
   * cadeia esgotada, propaga. Modelo lembrado sem cota ou não servido (Q54.2/Q60) é pulado sem
   * chamada de rede; a cadeia segue dele como se tivesse falhado.
   *
   * ADR-0030: agente com `avoid_family: implementer` (`trace.agent` na guarda) só recebe modelo
   * de família conhecida e diferente da do implementador — o pedido inclusive. Cada modelo
   * recusado sai em `model_family_blocked`. Sem alternativa permitida: `strict` falha fechado;
   * `prefer` tenta, por último, os recusados por mesma família que não serviram o implementador
   * (na ordem da cadeia), com `model_family_degraded`. `model` (emenda 2026-10-14): a cadeia na
   * ordem, recusados só os modelos do implementador (e família desconhecida); o que responder da
   * família do implementador sai em `model_family_degraded` (`reason: "family_guard_model"`).
   */
  async complete(
    messages: Message[],
    tools: ToolSchema[] | null = null,
    model: string | null = null,
    onChunk: ((delta: string) => void) | null = null,
    trace?: TraceContext,
    signal?: AbortSignal,
  ): Promise<LLMReply> {
    const requested = model || this.defaultModel; // '' cai no default, como o `or` do Python
    const started = performance.now();
    const attempted = new Set<string>();
    const agent = trace?.agent;
    const guarded = this.#family.guards(agent);
    const blocked: string[] = [];
    /** `prefer`: recusados por mesma família, candidatos à degradação (ordem da cadeia). */
    const deferred: string[] = [];
    const prefer = guarded && this.familyGuard === "prefer";
    const modelMode = guarded && this.familyGuard === "model";
    let degraded = false;
    /** Primeiro candidato não tentado e permitido pela guarda; os recusados ficam marcados. */
    const pick = (candidates: readonly string[]): string | undefined => {
      for (const c of candidates) {
        if (attempted.has(c)) continue;
        if (guarded) {
          const v = this.#family.verdict(c, this.defaultModel, modelMode ? "model" : "strict");
          if (!v.allowed) {
            attempted.add(c);
            blocked.push(c);
            if (prefer && v.reason === "same_family") deferred.push(c);
            if (this.#firstFamilyNotice("model_family_blocked", agent, c, trace))
              this.onEvent?.("model_family_blocked", {
                agent,
                requested,
                model: c,
                family: v.family,
                implementerFamilies: this.#family.implementerFamilies(this.defaultModel),
                reason: v.reason,
              });
            continue;
          }
        }
        return c;
      }
      return undefined;
    };
    /** Modelos de fato tentados (chamados ou pulados por cooldown) — fim de ciclo na degradação. */
    const tried = new Set<string>();
    /** `prefer`, outra família esgotada: mesma família, nunca o modelo do implementador. */
    const pickDegraded = (candidates: readonly string[]): string | undefined => {
      const own = this.#family.implementerModels(this.defaultModel);
      for (const c of candidates) {
        if (own.has(c) || tried.has(c)) continue;
        // recusado por outro motivo (família desconhecida) continua recusado
        if (attempted.has(c) && !deferred.includes(c)) continue;
        const v = this.#family.verdict(c, this.defaultModel);
        if (v.allowed || v.reason === "same_family") return c;
      }
      return undefined;
    };
    const advance = (current: string): string | undefined =>
      degraded
        ? (pickDegraded(deferred) ?? pickDegraded(this.fallbackModels[current] ?? []))
        : nextFallback(requested, current, this.fallbackModels, pick);
    /** Entra na degradação (`prefer`) quando a outra família acabou; senão undefined. */
    const degrade = (): string | undefined => {
      if (!prefer || degraded) return undefined;
      const d = pickDegraded(deferred);
      if (d === undefined) return undefined;
      degraded = true;
      return d;
    };

    let lastError: LLMError | null = null;
    const cooling: string[] = [];
    let m: string | undefined = pick([requested]) ?? pick(this.fallbackModels[requested] ?? []);
    let announced: string | undefined;
    for (;;) {
      if (m === undefined) m = degrade();
      if (m === undefined) {
        if (lastError === null && cooling.length) lastError = this.#coolingError(cooling);
        if (blocked.length && !degraded) {
          throw this.#familyExhausted(agent, requested, blocked, lastError);
        }
        if (lastError) throw lastError;
        throw this.#familyExhausted(agent, requested, blocked, null);
      }
      attempted.add(m);
      tried.add(m);
      if (degraded && announced !== m) {
        announced = m;
        if (this.#firstFamilyNotice("model_family_degraded", agent, m, trace))
          this.onEvent?.("model_family_degraded", {
            agent,
            requested,
            model: m,
            family: this.#family.family(m),
            implementerFamilies: this.#family.implementerFamilies(this.defaultModel),
            reason: "no_other_family_available",
            unusable: [...tried].filter((x) => x !== m),
          });
      }
      if (this.#cooling(m, agent)) {
        cooling.push(m);
        m = advance(m) ?? degrade();
        continue;
      }
      try {
        const reply = await this.#callModel(messages, tools, m, onChunk, trace, signal);
        // `model`: juiz servido pela família do implementador — marcado só quando de fato
        // respondeu (um 429 dele, seguido de reserva de outra família, não marca o run).
        const sameFamily =
          modelMode && this.#family.verdict(m, this.defaultModel, "model").sameFamily === true;
        if (sameFamily && this.#firstFamilyNotice("model_family_degraded", agent, m, trace)) {
          this.onEvent?.("model_family_degraded", {
            agent,
            requested,
            model: m,
            family: this.#family.family(m),
            implementerFamilies: this.#family.implementerFamilies(this.defaultModel),
            reason: "family_guard_model",
            unusable: [...tried].filter((x) => x !== m),
          });
        }
        this.#family.recordServed(agent, reply.model ?? m);
        return {
          ...reply,
          // o esforço enviado depende do id pedido (`m`), não do nome que o provedor devolve
          effort: effortFor(m, this.modelEffort),
          requestedModel: requested,
          durationMs: Math.round(performance.now() - started),
          ...(degraded || sameFamily ? { familyDegraded: true } : {}),
        };
      } catch (e) {
        if (!(e instanceof LLMError) || !e.fallbackable || signal?.aborted) throw e;
        lastError = e;
        if (e.unavailable) this.#remember(m, e.resetMs);
        if (e.providerExhausted) this.#coolProvider(m, e, agent);
        const next = advance(m) ?? degrade();
        if (next !== undefined) {
          this.onEvent?.("model_fallback", {
            from: m,
            to: next,
            status: e.status,
            detail: e.message.slice(0, 300),
            ...(agent !== undefined ? { agent } : {}),
            fromFamily: this.#family.family(m),
            toFamily: this.#family.family(next),
          });
        }
        m = next;
      }
    }
  }

  /** Lembra um modelo fora da cadeia: até o reset dito pelo proxy (teto 6 h) ou 15 min. */
  #remember(model: string, resetMs: number | null): void {
    const ttl = resetMs === null ? UNAVAILABLE_TTL_MS : Math.min(resetMs, QUOTA_TTL_CAP_MS);
    this.#unavailableUntil.set(model, this.#now() + ttl);
    this.#skipNoticed.delete(model);
  }

  /**
   * I2: 429 de cota da conta no provedor — todos os modelos do provedor de `model` (pelo `[quota]`)
   * ficam fora da cadeia até o reset (mesmo teto de 6 h do modelo), com um `provider_cooldown`.
   * Modelo sem provedor no `[quota]`: só ele fica lembrado (`#remember`).
   */
  #coolProvider(model: string, e: LLMError, agent: string | undefined): void {
    const provider = providerFor(model, this.quotaMap);
    if (provider === null) return;
    const ttl = e.resetMs === null ? UNAVAILABLE_TTL_MS : Math.min(e.resetMs, QUOTA_TTL_CAP_MS);
    const until = this.#now() + ttl;
    this.#providerUntil.set(provider, until);
    // os modelos do provedor pulados nesta janela avisam de novo (`model_cooldown_skip`)
    for (const m of this.#skipNoticed) {
      if (providerFor(m, this.quotaMap) === provider) this.#skipNoticed.delete(m);
    }
    this.onEvent?.("provider_cooldown", {
      provider,
      model,
      until: new Date(until).toISOString(),
      status: e.status,
      ...(e.providerExhausted?.proxyProvider
        ? { proxyProvider: e.providerExhausted.proxyProvider }
        : {}),
      ...(agent !== undefined ? { agent } : {}),
    });
  }

  /** Fim da janela fora da cadeia de `model` (o maior entre o do modelo e o do provedor); senão undefined. */
  #untilOf(model: string): number | undefined {
    const now = this.#now();
    let until = this.#unavailableUntil.get(model);
    if (until !== undefined && until <= now) {
      this.#unavailableUntil.delete(model);
      until = undefined;
    }
    const provider = this.#providerUntil.size ? providerFor(model, this.quotaMap) : null;
    const p = provider === null ? undefined : this.#providerUntil.get(provider);
    if (provider !== null && p !== undefined && p <= now) this.#providerUntil.delete(provider);
    else if (p !== undefined && (until === undefined || p > until)) until = p;
    return until;
  }

  /**
   * Modelo lembrado como sem cota/não servido (ou do provedor sem cota) e ainda dentro da janela.
   * O primeiro pulo de cada janela sai em `model_cooldown_skip` (um evento por modelo lembrado,
   * não um por chamada).
   */
  #cooling(model: string, agent: string | undefined): boolean {
    const until = this.#untilOf(model);
    if (until === undefined) return false;
    if (!this.#skipNoticed.has(model)) {
      this.#skipNoticed.add(model);
      this.onEvent?.("model_cooldown_skip", {
        model,
        until: new Date(until).toISOString(),
        ...(agent !== undefined ? { agent } : {}),
      });
    }
    return true;
  }

  /** I3: primeira vez de (evento, agente, modelo) neste cliente, ou o loop do agente recomeçou. */
  #firstFamilyNotice(
    type: string,
    agent: string | undefined,
    model: string,
    trace: TraceContext | undefined,
  ): boolean {
    const key = `${type}\u0000${agent ?? ""}\u0000${model}`;
    const iteration = trace?.iteration ?? Number.POSITIVE_INFINITY;
    const last = this.#familyNoticed.get(key);
    this.#familyNoticed.set(key, iteration);
    return last === undefined || (Number.isFinite(iteration) && iteration <= last);
  }

  /** Cadeia inteira lembrada sem cota: falha sem chamar o proxy, com o 429 que a pôs ali. */
  #coolingError(models: readonly string[]): LLMError {
    const list = (until: string): string =>
      models
        .map((m) => `${m} ${until} ${new Date(this.#untilOf(m) ?? 0).toISOString()}`)
        .join(", ");
    return new LLMError(
      {
        model: `HTTP 429 (remembered): no quota or not served, proxy not called: ${list("until")}`,
        operator: `HTTP 429 (lembrado): sem cota ou não servido, sem chamar o proxy: ${list("até")}`,
      },
      429,
      true,
      true,
    );
  }

  /**
   * ADR-0043: modelo lembrado como sem cota ou não servido, ainda na janela — o painel de juízes
   * pula esse candidato sem chamar o proxy. Só consulta: não emite `model_cooldown_skip`.
   */
  unavailable(model: string): boolean {
    return this.#untilOf(model) !== undefined;
  }

  /** Troca os agentes que evitam a família do implementador (perfis com `avoid_family`). */
  guardAgents(agents: Iterable<string>): void {
    this.#family.setGuarded(agents);
  }

  /** ADR-0030: falha fechado — nunca um modelo da família do implementador em silêncio. */
  #familyExhausted(
    agent: string | undefined,
    requested: string,
    blocked: readonly string[],
    cause: LLMError | null,
  ): LLMError {
    const implementer = this.#family.implementerFamilies(this.defaultModel);
    this.onEvent?.("model_family_exhausted", {
      agent,
      requested,
      blocked: [...blocked],
      implementerFamilies: implementer,
      status: cause?.status ?? null,
      mode: this.familyGuard,
    });
    const fams = implementer.map((f) => f ?? "desconhecida").join(", ");
    const families = implementer.map((f) => f ?? "unknown").join(", ");
    const models = [...this.#family.implementerModels(this.defaultModel)].join(", ");
    const tail = cause ? `; último erro: ${cause.operatorMessage}` : "";
    const lastError = cause ? `; last error: ${cause.message}` : "";
    const fora =
      this.familyGuard === "model"
        ? `fora dos modelos do implementador (${models}; famílias ${fams})`
        : `fora da família do implementador (${fams})`;
    const outside =
      this.familyGuard === "model"
        ? `outside the implementer's models (${models}; families ${families})`
        : `outside the implementer's family (${families})`;
    const guard = `(avoid_family: implementer, family_guard ${this.familyGuard})`;
    return new LLMError(
      {
        model: `BLOCKED: agent '${agent}' ${guard} has no allowed model ${outside}; requested ${requested}, refused ${blocked.join(", ") || "none"}${lastError}`,
        operator: `BLOCKED: agente '${agent}' ${guard} sem modelo permitido ${fora}; pedido ${requested}, recusados ${blocked.join(", ") || "nenhum"}${tail}`,
      },
      cause?.status ?? null,
      false,
    );
  }
  /**
   * Tentativas num único modelo. Timeout/falha de conexão: repete uma vez
   * (achado no hx run --ui paralelo, proxy saturado). 502/503/504: até
   * `retries` tentativas com backoff exponencial + jitter, respeitando
   * `retry-after`, teto 60 s (SPEC-0013 Q07). 429 vai direto ao fallback;
   * 4xx restantes não repetem.
   */
  async #callModel(
    messages: Message[],
    tools: ToolSchema[] | null,
    m: string,
    onChunk: ((delta: string) => void) | null,
    trace: TraceContext | undefined,
    signal: AbortSignal | undefined,
  ): Promise<LLMReply> {
    // Q41.3: breakpoint de cache por modelo tentado — o fallback para um não-Claude sai sem ele.
    const body: Record<string, unknown> = {
      model: m,
      messages: wireMessages(messages, m, this.inlineSystem),
    };
    // ADR-0042: com esforço, sem `temperature` — raciocínio estendido recusa temperature ≠ 1.
    const effort = effortFor(m, this.modelEffort);
    if (effort === null) body.temperature = this.temperature;
    else body.reasoning_effort = effort;
    if (tools?.length) body.tools = tools;
    let streaming = onChunk !== null && !this.#noStream.has(m);
    if (streaming) {
      body.stream = true;
      body.stream_options = { include_usage: true };
    }
    let connRetried = false;
    for (let attempt = 1; ; attempt++) {
      this.#checkAbort(signal);
      const timer = new AbortController();
      let handle: ReturnType<typeof setTimeout> | undefined;
      const arm = () => {
        clearTimeout(handle);
        handle = setTimeout(
          () => timer.abort(new DOMException("timeout do LLM", "TimeoutError")),
          this.timeout,
        );
      };
      const disarm = () => clearTimeout(handle);
      arm();
      const fetchSignal = signal ? AbortSignal.any([timer.signal, signal]) : timer.signal;

      let resp: Response;
      try {
        resp = await this.#transport(`${this.baseUrl}/chat/completions`, {
          method: "POST",
          headers: {
            ...authHeaders(this.apiKey, this.authHeader, this.extraHeaders),
            "Content-Type": "application/json",
            ...(trace
              ? {
                  // Trace onde o hx registra a chamada: a da sessão interativa,
                  // se houver; senão a do run (ADR-0011, emenda 2026-10-01).
                  "X-Langfuse-Trace-Id": langfuseTraceId(trace.sessionId ?? trace.runId),
                  "X-Hx-Run-Id": trace.runId,
                  ...(trace.sessionId ? { "X-Hx-Session-Id": trace.sessionId } : {}),
                  "X-Hx-Agent": trace.agent,
                  "X-Hx-Iteration": String(trace.iteration),
                }
              : {}),
          },
          body: JSON.stringify(body),
          signal: fetchSignal,
        });
      } catch (e) {
        disarm();
        // fita divergente/esgotada: determinística, sem retry nem fallback
        if (e instanceof TapeMismatch) throw new LLMError(e.message);
        this.#checkAbort(signal);
        if (!connRetried) {
          connRetried = true;
          continue;
        }
        throw new LLMError(
          {
            model: `connection to the proxy at ${this.baseUrl} failed: ${String(e)}`,
            operator: `falha de conexão com o proxy em ${this.baseUrl}: ${String(e)}`,
          },
          null,
          true,
        );
      }
      if (!resp.ok) {
        disarm();
        // O corpo inteiro decide a cota e o reset (o `reset_seconds` vem no fim); a mensagem leva 500.
        const errBody = await resp.text();
        const detail = errBody.slice(0, 500);
        // Login vencido (ADR-0045): repetir não traz a credencial de volta; vai direto ao fallback.
        const relogin = loginExpired(resp.status, errBody);
        const retryable =
          (RETRY_STATUSES.has(resp.status) && !relogin) || proxyAliasFailure(resp.status, detail);
        if (retryable && attempt < this.retries) {
          const hinted = retryAfterMs(resp.headers);
          const backoff = BACKOFF_BASE_MS * 2 ** (attempt - 1) * (1 + Math.random() * 0.25);
          const delayMs = Math.round(Math.min(hinted ?? backoff, RETRY_CAP_MS));
          this.onEvent?.("llm_retry", { model: m, status: resp.status, attempt, delayMs });
          try {
            await this.#sleep(delayMs, signal);
          } catch {
            throw new LLMError({
              model: "LLM call cancelled during the retry backoff",
              operator: "chamada ao LLM cancelada durante o backoff",
            });
          }
          continue;
        }
        // Streaming recusado pelo caminho do provedor: repete o MESMO modelo sem stream, uma vez,
        // e lembra para as próximas chamadas (SPEC-0013 Q58).
        const semStream = streamUnsupported(resp.status, detail);
        if (semStream && streaming) {
          streaming = false;
          body.stream = undefined;
          body.stream_options = undefined;
          this.#noStream.add(m);
          this.onEvent?.("llm_stream_disabled", { model: m, status: resp.status });
          continue;
        }
        // Modelo que o proxy não conhece (catálogo atualizado, modelo retirado): a cadeia de
        // fallback existe para isso; a cota esgotada também, e fica lembrada como ele (Q60); o 400
        // de stream que persiste sem stream também (Q58). Outro 400 (pedido inválido) continua fatal.
        const quota = quotaExhausted(resp.status, errBody);
        const unavailable = modelUnavailable(resp.status, detail) || quota;
        const transient = resp.status === 429 || retryable || unavailable || semStream || relogin;
        const reset = quota ? resetSeconds(errBody, this.#now()) : null;
        const ofProvider = providerQuotaExhausted(resp.status, errBody)
          ? { proxyProvider: exhaustedProviderOf(errBody) }
          : null;
        throw new LLMError(
          httpMessage(resp.status, detail, this.baseUrl, m),
          resp.status,
          transient,
          unavailable,
          reset === null ? null : reset * 1000,
          ofProvider,
        );
      }
      try {
        if (streaming && onChunk) return await this.#readStream(resp, m, onChunk, arm);
        const reply = this.#replyFromPayload((await resp.json()) as RawPayload, m);
        // Quem pediu stream e recebeu a resposta inteira (Q58) vê o texto num pedaço só.
        if (onChunk && reply.content) onChunk(reply.content);
        return reply;
      } catch (e) {
        if (e instanceof LLMError) throw e;
        this.#checkAbort(signal);
        // Timeout no meio da resposta (proxy lento, ou o run ficou congelado por `hx pause` e o
        // relógio do timeout correu): repete o pedido uma vez, como a falha de conexão acima.
        if (timer.signal.aborted && !connRetried) {
          connRetried = true;
          this.onEvent?.("llm_retry", {
            model: m,
            status: null,
            attempt,
            delayMs: 0,
            reason: "timeout",
          });
          continue;
        }
        throw new LLMError({
          model: `proxy response interrupted: ${String(e)}`,
          operator: `resposta do proxy interrompida: ${String(e)}`,
        });
      } finally {
        disarm();
      }
    }
  }

  #checkAbort(signal: AbortSignal | undefined): void {
    if (signal?.aborted) {
      throw new LLMError({ model: "LLM call cancelled", operator: "chamada ao LLM cancelada" });
    }
  }

  #replyFromPayload(payload: RawPayload, model: string): LLMReply {
    const msg = payload.choices?.[0]?.message ?? {};
    const calls: ToolCall[] = (msg.tool_calls ?? []).map((tc) => ({
      id: tc.id ?? "",
      name: tc.function?.name ?? "",
      arguments: tc.function?.arguments ?? "",
    }));
    const inTok = payload.usage?.prompt_tokens ?? 0;
    const outTok = payload.usage?.completion_tokens ?? 0;
    const cache = cacheTokens(payload.usage);
    const finish = payload.choices?.[0]?.finish_reason ?? null;
    return this.#buildReply(
      msg.content ?? null,
      calls,
      inTok,
      outTok,
      cache,
      payload,
      model,
      finish,
    );
  }

  /** `rearm` reinicia o timeout a cada chunk: inatividade, não duração total. */
  async #readStream(
    resp: Response,
    model: string,
    onChunk: (delta: string) => void,
    rearm: () => void,
  ): Promise<LLMReply> {
    const parts: string[] = [];
    const frags = new Map<number, { id: string | null; name: string | null; arguments: string }>();
    let usage: RawUsage | undefined;
    let finish: string | null = null;

    const reader = resp.body?.getReader();
    if (!reader) {
      throw new LLMError({
        model: "streaming response without a body",
        operator: "resposta de streaming sem corpo",
      });
    }
    const decoder = new TextDecoder();
    let buf = "";
    let streamDone = false;
    while (!streamDone) {
      const { done, value } = await reader.read();
      if (done) break;
      rearm();
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const line of lines) {
        const t = line.trim();
        if (!t.startsWith("data: ")) continue;
        const data = t.slice(6);
        if (data === "[DONE]") {
          streamDone = true;
          break;
        }
        let chunk: RawPayload;
        try {
          chunk = JSON.parse(data) as RawPayload;
        } catch {
          continue;
        }
        // objeto `usage` vazio não conta como "veio usage" (em JS `{}` é truthy)
        if (chunk.usage && Object.keys(chunk.usage).length > 0) usage = chunk.usage;
        const fr = chunk.choices?.[0]?.finish_reason;
        if (fr) finish = fr;
        const delta = chunk.choices?.[0]?.delta ?? {};
        if (delta.content) {
          parts.push(delta.content);
          onChunk(delta.content);
        }
        for (const tc of delta.tool_calls ?? []) {
          const i = tc.index ?? 0;
          let slot = frags.get(i);
          if (!slot) {
            slot = { id: null, name: null, arguments: "" };
            frags.set(i, slot);
          }
          if (tc.id) slot.id = tc.id;
          if (tc.function?.name) slot.name = tc.function.name;
          if (tc.function?.arguments) slot.arguments += tc.function.arguments;
        }
      }
    }
    // saímos no [DONE] sem drenar o corpo — libera o socket para reuso.
    if (streamDone) await reader.cancel().catch(() => {});

    const text = parts.join("");
    const calls: ToolCall[] = [...frags.keys()]
      .sort((a, b) => a - b)
      .map((i) => {
        const s = frags.get(i)!;
        return { id: s.id ?? "", name: s.name ?? "", arguments: s.arguments };
      });
    const estimated = usage === undefined;
    const inTok = usage?.prompt_tokens ?? 0;
    const outTok = usage?.completion_tokens ?? (estimated ? Math.floor(text.length / 4) : 0);
    const cache = cacheTokens(usage);
    const raw = estimated ? { usageEstimated: true } : { streamed: true };
    return this.#buildReply(text || null, calls, inTok, outTok, cache, raw, model, finish);
  }

  #buildReply(
    content: string | null,
    calls: ToolCall[],
    inTok: number,
    outTok: number,
    cache: { read: number; created: number },
    raw: unknown,
    model: string,
    finishReason: string | null,
  ): LLMReply {
    // Custo = equivalente de API (ADR-0011, emenda 2026-10-03). Sem preço: 0 marcado
    // como desconhecido, nunca 0 silencioso.
    const price = priceFor(model, this.prices);
    if (!price && !this.#unpricedWarned.has(model)) {
      this.#unpricedWarned.add(model);
      this.onEvent?.("cost_unknown", { model });
    }
    const costUsd = price ? costFor(price, inTok, outTok, cache.read, cache.created) : 0;
    return {
      content,
      toolCalls: calls,
      raw,
      usage: {
        inputTokens: inTok,
        outputTokens: outTok,
        costUsd,
        cachedInputTokens: cache.read,
        cacheCreationInputTokens: cache.created,
        costKnown: price !== undefined,
      },
      provider: providerFor(model, this.quotaMap),
      model,
      finishReason,
    };
  }
}
