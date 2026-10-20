// decisão: ADR-0046 (o shim do anthropic-shim mora no hx)
// Shim do hx (antes o repositório anthropic-shim, commit 43f9f6a): Anthropic Messages API na
// frente (`/v1/messages`, a porta Anthropic, que nenhum setup usa) e `/openai/v1` (a do hx), dialeto OpenAI
// atrás (CLIProxy, NVIDIA NIM, OpenRouter). `startShim` sobe o servidor; `hx shim serve` o chama.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ensureUpstream } from "./autostart.ts";
import { CacheAffinity, cachePlan } from "./cache.ts";
import { requiresToolCalling, toolCallingCapable } from "./capabilities.ts";
import { catalogForClient } from "./client-catalog.ts";
import { loadConfig } from "./config.ts";
import { ContextMetrics } from "./context-metrics.ts";
import { compactContext, fitContextToBudget } from "./context.ts";
import { AiMemoryProvider, injectRelevantMemory, latestUserText } from "./memory.ts";
import { ModelAvailability } from "./model-availability.ts";
import {
  LangfuseExporter,
  TraceLogger,
  summarizeAnthropicTools,
  summarizeOpenAITools,
} from "./observability.ts";
import { augmentProviderSystemPrompt } from "./provider-prompts.ts";
import {
  OPENROUTER_FREE_MODELS,
  isOpenRouterFreeModel,
  isOpenRouterModel,
  resolveProvider,
} from "./provider.ts";
import { type Features, resolveRoute } from "./routing.ts";
import { normalizeOpenAIToolSchemas } from "./schema-normalizer.ts";
import { streamAnthropic } from "./sse.ts";
import { AdaptiveTokenCounter, ExactTokenCounter } from "./tokenizer.ts";
import {
  anthropicToOpenAIRequest,
  cacheStrategyFor,
  mapModel,
  normalizeOpenAIEffort,
  openAIModelsToAnthropic,
  openAIToAnthropicResponse,
} from "./translate.ts";
import { isObj } from "./util.ts";

// Start-Process/serviços do Windows nem sempre herdam o ambiente do terminal.
// O arquivo local é gitignored e completa somente variáveis ainda ausentes.
export interface ShimOptions {
  /** `shim.toml`; ausente = defaults (upstream CLIProxy em 127.0.0.1:8317). */
  configPath: string;
  /** Ambiente de onde saem as chaves (`HX_PROXY_KEY`, a do upstream, NVIDIA, OpenRouter…). */
  env: Record<string, string | undefined>;
  /** Onde o shim guarda o que aprende (razões de tokens, saúde dos modelos). */
  stateDir: string;
  log?: (line: string) => void;
}

export interface ShimServer {
  port: number;
  stop(): void;
}

/**
 * `KEY=valor` de um arquivo de ambiente (o `$HX_HOME/shim.env`); ausente = vazio. Quem chama põe
 * por cima do ambiente: as chaves do shim são as do arquivo, não um `$HX_PROXY_KEY` antigo do shell.
 */
export function envFromFile(path: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(path)) return out;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trim());
    if (match?.[1]) out[match[1]] = match[2] ?? "";
  }
  return out;
}

export async function startShim(opts: ShimOptions): Promise<ShimServer> {
  const env = opts.env;
  const log = opts.log ?? ((line: string) => console.log(line));

  const cfg = await loadConfig(opts.configPath);
  const upstreamKey = env[cfg.upstream.apiKeyEnv] ?? "";
  const nvidia = cfg.nvidia;
  const nvidiaKey = nvidia ? (env[nvidia.apiKeyEnv] ?? "") : "";
  const openrouter = cfg.openrouter;
  const openrouterKey = openrouter ? (env[openrouter.apiKeyEnv] ?? "") : "";
  const providerConfig = {
    upstream: { baseUrl: cfg.upstream.baseUrl },
    nvidia: nvidia ? { enabled: nvidia.enabled, baseUrl: nvidia.baseUrl } : undefined,
    openrouter: openrouter
      ? {
          enabled: openrouter.enabled,
          baseUrl: openrouter.baseUrl,
          siteUrl: openrouter.siteUrl,
          appName: openrouter.appName,
        }
      : undefined,
  };
  const providerKeys = { upstream: upstreamKey, nvidia: nvidiaKey, openrouter: openrouterKey };
  const harnessKey = env.HX_PROXY_KEY ?? "";
  const contextPolicy = cfg.context ?? {
    maxInputTokens: 120_000,
    keepRecentTokens: 20_000,
    microcompactAt: 0.6,
    fullcompactAt: 0.8,
    exactCountAt: 0.5,
    countTimeoutMs: 3_000,
  };
  const tokenCounter = new AdaptiveTokenCounter(join(opts.stateDir, "context-token-ratios.json"));
  const exactTokenCounter = new ExactTokenCounter({
    upstreamBaseUrl: cfg.upstream.baseUrl,
    upstreamKey,
    nvidiaBaseUrl: nvidia?.baseUrl,
    nvidiaKey,
    openrouterBaseUrl: openrouter?.baseUrl,
    openrouterKey,
    modelMap: cfg.models,
    timeoutMs: contextPolicy.countTimeoutMs,
  });
  const contextMetrics = new ContextMetrics();
  const cacheAffinity = new CacheAffinity(
    cfg.cache ?? {
      enabled: false,
      affinityTtlMs: 5 * 60_000,
      maxEntries: 1_024,
    },
  );
  const memoryConfig = cfg.memory ?? {
    enabled: false,
    baseUrl: "http://127.0.0.1:49374",
    authTokenEnv: "AI_MEMORY_AUTH_TOKEN",
    project: "meu-harness",
    maxResults: 5,
    maxChars: 6000,
    timeoutMs: 800,
    minQueryChars: 12,
    cacheMaxEntries: 256,
    cacheTtlMs: 60_000,
    negativeCacheTtlMs: 15_000,
    maxConcurrent: 4,
    breakerThreshold: 3,
    breakerCooldownMs: 30_000,
    breakerMaxCooldownMs: 300_000,
    maxResponseBytes: 262_144,
  };
  const memory = new AiMemoryProvider(memoryConfig, env[memoryConfig.authTokenEnv] ?? "");
  const langfuseConfig = cfg.langfuse ?? {
    enabled: false,
    hostEnv: "LANGFUSE_HOST",
    publicKeyEnv: "LANGFUSE_PUBLIC_KEY",
    secretKeyEnv: "LANGFUSE_SECRET_KEY",
  };
  const traceLogger = new TraceLogger(
    cfg.observability ?? { enabled: false, log: "" },
    new LangfuseExporter({
      enabled: langfuseConfig.enabled,
      host: env[langfuseConfig.hostEnv] ?? "",
      publicKey: env[langfuseConfig.publicKeyEnv] ?? "",
      secretKey: env[langfuseConfig.secretKeyEnv] ?? "",
    }),
  );
  const modelAvailability = new ModelAvailability({
    ...cfg.modelHealth,
    permanentUnavailablePath: join(opts.stateDir, "model-health.json"),
  });

  const boot = await ensureUpstream(cfg);
  log(`upstream ${cfg.upstream.baseUrl} — ${boot.note}`);

  function err(status: number, type: string, message: string, traceId?: string): Response {
    return new Response(JSON.stringify({ type: "error", error: { type, message } }), {
      status,
      headers: {
        "content-type": "application/json",
        ...(traceId ? { "x-shim-trace-id": traceId } : {}),
      },
    });
  }

  function errType(status: number): string {
    if (status === 401 || status === 403) return "authentication_error";
    if (status === 429) return "rate_limit_error";
    if (status === 400) return "invalid_request_error";
    if (status >= 500) return "api_error";
    return "api_error";
  }

  /** Não registra payloads upstream, que podem repetir o prompt original. */
  function upstreamErrorReason(detail: string): string {
    try {
      const parsed: unknown = JSON.parse(detail);
      if (isObj(parsed)) {
        const error = isObj(parsed.error) ? parsed.error : undefined;
        const message = error?.message ?? parsed.message ?? parsed.detail;
        if (typeof message === "string") return message.slice(0, 500);
      }
    } catch {
      // Alguns upstreams retornam texto simples; use-o como detalhe conciso.
    }
    return detail.replace(/\s+/g, " ").slice(0, 500);
  }

  async function modelsCatalog(): Promise<Record<string, unknown>> {
    const data: Record<string, unknown>[] = [];
    const add = async (
      url: string,
      key: string,
      prefix = "",
      extraHeaders: Record<string, string> = {},
    ) => {
      if (!key) return;
      const response = await fetch(url, {
        headers: { authorization: `Bearer ${key}`, ...extraHeaders },
      });
      if (!response.ok) return;
      const value: unknown = await response.json();
      if (!isObj(value) || !Array.isArray(value.data)) return;
      for (const model of value.data.filter(isObj)) {
        const id = String(model.id ?? "");
        data.push({ ...model, id: prefix + id, display_name: String(model.id ?? id) });
      }
    };
    await add(`${cfg.upstream.baseUrl}/models`, upstreamKey);
    if (nvidia?.enabled && nvidiaKey) await add(`${nvidia.baseUrl}/models`, nvidiaKey, "nvidia-");
    if (openrouter?.enabled && openrouterKey) {
      for (const modelId of OPENROUTER_FREE_MODELS) {
        data.push({
          id: `openrouter-${modelId}`,
          display_name: modelId,
          created: Math.floor(Date.now() / 1000),
        });
      }
    }
    return { data };
  }

  function freeOpenRouterCatalog(data: Record<string, unknown>[]): Record<string, unknown>[] {
    return data.filter((model) => {
      const canonical = mapModel(String(model.id ?? ""), cfg.models);
      return !isOpenRouterModel(canonical) || isOpenRouterFreeModel(canonical);
    });
  }

  function listableCatalog(data: Record<string, unknown>[]): Record<string, unknown>[] {
    const BLOCKLIST = ["claude-3-5-haiku-20241022", "claude-3-7-sonnet-20250219"];
    return freeOpenRouterCatalog(data).filter((model) => {
      const id = String(model.id ?? "");
      if (!id || BLOCKLIST.includes(id)) return false;
      const target = resolveProvider(mapModel(id, cfg.models), providerConfig, providerKeys);
      return modelAvailability.canList(target);
    });
  }

  const server = Bun.serve({
    port: cfg.server.port,
    hostname: cfg.server.host,
    idleTimeout: 255,
    async fetch(req): Promise<Response> {
      const url = new URL(req.url);

      // OpenAI-compatible front door for hx. It deliberately exposes the full
      // configured catalog; the Anthropic front door below remains restricted.
      if (req.method === "GET" && url.pathname === "/openai/v1/models") {
        if (!harnessKey || req.headers.get("authorization") !== `Bearer ${harnessKey}`)
          return new Response(
            JSON.stringify({ error: { message: "invalid API key", type: "authentication_error" } }),
            { status: 401, headers: { "content-type": "application/json" } },
          );
        const catalog = await modelsCatalog();
        return Response.json({
          object: "list",
          data: catalogForClient(catalog.data as Record<string, unknown>[], "openai"),
        });
      }

      if (req.method === "POST" && url.pathname === "/openai/v1/chat/completions") {
        if (!harnessKey || req.headers.get("authorization") !== `Bearer ${harnessKey}`)
          return new Response(
            JSON.stringify({ error: { message: "invalid API key", type: "authentication_error" } }),
            { status: 401, headers: { "content-type": "application/json" } },
          );
        const payload: unknown = await req.json().catch(() => undefined);
        if (!isObj(payload) || typeof payload.model !== "string")
          return new Response(
            JSON.stringify({
              error: { message: "model is required", type: "invalid_request_error" },
            }),
            { status: 400, headers: { "content-type": "application/json" } },
          );
        const target = resolveProvider(
          mapModel(payload.model, cfg.models),
          providerConfig,
          providerKeys,
        );
        const normalized = normalizeOpenAIEffort({ ...payload, model: target.model });
        const upstream = await fetch(`${target.baseUrl}/chat/completions`, {
          method: "POST",
          headers: target.headers,
          body: JSON.stringify(normalized),
        });
        return new Response(upstream.body, {
          status: upstream.status,
          headers: { "content-type": upstream.headers.get("content-type") ?? "application/json" },
        });
      }

      if (
        req.method === "GET" &&
        (url.pathname === "/v1/models" || url.pathname === "/anthropic/v1/models")
      ) {
        try {
          const j = await modelsCatalog();
          const models = openAIModelsToAnthropic(j, cfg.models, true);
          const eligible = Array.isArray(models.data) ? models.data.filter(isObj) : [];
          const listable = catalogForClient(listableCatalog(eligible), "anthropic");
          const filtered = {
            ...models,
            data: listable.filter((model) => {
              const canonical = mapModel(String(model.id ?? ""), cfg.models);
              return toolCallingCapable(canonical, cfg.capabilities);
            }),
          };
          return Response.json(filtered);
        } catch (e) {
          return err(502, "api_error", `upstream inacessível: ${String(e)}`);
        }
      }

      if (req.method === "GET" && url.pathname === "/v1/models/all") {
        try {
          const j = await modelsCatalog();
          const models = openAIModelsToAnthropic(j, cfg.models, true);
          const data = Array.isArray(models.data) ? models.data.filter(isObj) : [];
          return Response.json({ ...models, data: listableCatalog(data) });
        } catch (e) {
          return err(502, "api_error", `upstream inacessível: ${String(e)}`);
        }
      }

      if (req.method === "GET" && url.pathname === "/v1/context/metrics") {
        return Response.json(contextMetrics.snapshot(), {
          headers: { "cache-control": "no-store" },
        });
      }

      if (req.method === "GET" && url.pathname === "/v1/memory/health") {
        return Response.json(memory.stats(), { headers: { "cache-control": "no-store" } });
      }

      if (req.method === "POST" && url.pathname === "/v1/messages/count_tokens") {
        try {
          const value: unknown = await req.json();
          if (!isObj(value)) return err(400, "invalid_request_error", "corpo inválido");
          const model = mapModel(String(value.model ?? ""), cfg.models);
          if (isOpenRouterModel(model) && !isOpenRouterFreeModel(model)) {
            return err(
              400,
              "invalid_request_error",
              `modelo OpenRouter pago recusado: ${String(value.model ?? "")}; somente modelos com o sufixo :free são permitidos`,
            );
          }
          const exact = await exactTokenCounter.count(value, model);
          contextMetrics.tokenCount(exact !== undefined);
          return Response.json({ input_tokens: exact ?? tokenCounter.estimate(value, model) });
        } catch {
          return err(400, "invalid_request_error", "corpo não é JSON válido");
        }
      }

      // Expõe a cota da assinatura Claude através do mesmo shim usado pelo
      // cliente. O CLIProxy faz a chamada OAuth usando a credencial escolhida;
      // sem a chave de management falhamos de forma explícita, sem inventar
      // percentuais para o statusbar.
      if (
        req.method === "GET" &&
        (url.pathname === "/api/oauth/usage" || url.pathname === "/v1/usage")
      ) {
        const management = cfg.management ?? {
          baseUrl: cfg.upstream.baseUrl.replace(/\/v1\/?$/, ""),
          keyEnv: "CLIPROXY_MANAGEMENT_KEY",
          authIndex: "0",
          usageUrl: "https://api.anthropic.com/api/oauth/usage",
        };
        const managementKey = env[management.keyEnv] ?? "";
        if (!managementKey) {
          return err(503, "api_error", `cota indisponível: configure $${management.keyEnv}`);
        }
        try {
          const managementResponse = await fetch(`${management.baseUrl}/v0/management/api-call`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${managementKey}`,
              "x-management-key": managementKey,
              "content-type": "application/json",
            },
            body: JSON.stringify({
              auth_index: url.searchParams.get("auth_index") ?? management.authIndex,
              method: "GET",
              url: management.usageUrl,
              header: {
                Authorization: "Bearer $TOKEN$",
                Accept: "application/json",
                "User-Agent": "anthropic-shim",
                "anthropic-beta": "oauth-2025-04-20",
              },
            }),
          });
          if (!managementResponse.ok)
            return err(
              managementResponse.status,
              errType(managementResponse.status),
              "CLIProxy management indisponível",
            );
          const result = (await managementResponse.json()) as {
            status_code?: number;
            body?: string;
          };
          const status = Number(result.status_code) || 502;
          if (!result.body) return err(status, errType(status), "resposta de cota vazia");
          return new Response(result.body, {
            status,
            headers: { "content-type": "application/json", "cache-control": "no-store" },
          });
        } catch (e) {
          return err(502, "api_error", `falha ao consultar cota: ${String(e)}`);
        }
      }

      if (
        req.method === "POST" &&
        (url.pathname === "/v1/messages" || url.pathname === "/anthropic/v1/messages")
      ) {
        const trace = traceLogger.start(req.method, url.pathname, {
          langfuseTraceId: req.headers.get("x-langfuse-trace-id") || undefined,
          hxRunId: req.headers.get("x-hx-run-id") || undefined,
          hxAgent: req.headers.get("x-hx-agent") || undefined,
          hxIteration: req.headers.get("x-hx-iteration") || undefined,
        });
        const startedAt = performance.now();
        let body: Record<string, unknown>;
        try {
          const parsed: unknown = await req.json();
          if (!isObj(parsed)) {
            trace.event("request_rejected", {
              reason: "body_not_object",
              duration_ms: Math.round(performance.now() - startedAt),
            });
            return err(400, "invalid_request_error", "corpo não é um objeto JSON", trace.id);
          }
          body = parsed;
        } catch {
          trace.event("request_rejected", {
            reason: "body_not_json",
            duration_ms: Math.round(performance.now() - startedAt),
          });
          return err(400, "invalid_request_error", "corpo não é JSON válido", trace.id);
        }

        const wantStream = body.stream === true;
        const requestedModel = String(body.model ?? "");
        const features: Features = {
          toolCalling: Array.isArray(body.tools) && body.tools.length > 0,
          vision:
            Array.isArray(body.messages) &&
            body.messages.some(
              (m) =>
                isObj(m) &&
                Array.isArray(m.content) &&
                m.content.some((c) => isObj(c) && c.type === "image"),
            ),
          streaming: wantStream,
        };

        const routedModel = resolveRoute(requestedModel, features, cfg);
        body.model = routedModel;
        const metricModel = mapModel(routedModel, cfg.models);
        if (isOpenRouterModel(metricModel) && !isOpenRouterFreeModel(metricModel)) {
          trace.event("request_rejected", {
            reason: "openrouter_paid_model",
            model: requestedModel,
            duration_ms: Math.round(performance.now() - startedAt),
          });
          return err(
            400,
            "invalid_request_error",
            `modelo OpenRouter pago recusado: ${requestedModel}; somente modelos com o sufixo :free são permitidos`,
            trace.id,
          );
        }
        // O Claude Code continua controlando o prompt base; apenas GPT/Gemini
        // recebem instruções adicionais para reduzir chamadas de tools inválidas.
        body.system = augmentProviderSystemPrompt(metricModel, body.system);
        trace.event("anthropic_request", {
          model: requestedModel,
          stream: wantStream,
          tools: summarizeAnthropicTools(body),
        });
        const originalMessages = Array.isArray(body.messages) ? body.messages : [];
        const originalInput = { ...body, messages: originalMessages };
        const adaptiveBefore = tokenCounter.estimate(originalInput, metricModel);
        let exactBefore: number | undefined;
        if (adaptiveBefore >= contextPolicy.maxInputTokens * contextPolicy.exactCountAt) {
          exactBefore = await exactTokenCounter.count(originalInput, requestedModel);
          contextMetrics.tokenCount(exactBefore !== undefined);
          if (exactBefore !== undefined)
            tokenCounter.calibrate(metricModel, originalInput, exactBefore);
        }
        let firstCount = true;
        const contextResult = Array.isArray(body.messages)
          ? compactContext(body.messages, contextPolicy, (value) => {
              if (firstCount && exactBefore !== undefined) {
                firstCount = false;
                return exactBefore;
              }
              firstCount = false;
              return tokenCounter.estimate({ ...originalInput, messages: value }, metricModel);
            })
          : { messages: [], stats: undefined };
        let memoryTokens = 0;
        if (Array.isArray(body.messages)) {
          let nextMessages = contextResult.messages;
          if (memoryConfig.enabled) {
            const recalled = await memory.query(latestUserText(originalMessages));
            contextMetrics.memoryQuery(recalled.hit);
            trace.event("memory_processed", {
              status: recalled.status,
              hit: recalled.hit,
              cached: recalled.cached,
              duration_ms: recalled.durationMs,
              injected_chars: recalled.text.length,
            });
            if (recalled.hit) {
              nextMessages = injectRelevantMemory(nextMessages, recalled.text);
              memoryTokens = tokenCounter.estimate(recalled.text, metricModel);
            }
          }
          const finalFit = fitContextToBudget(nextMessages, contextPolicy.maxInputTokens, (value) =>
            tokenCounter.estimate({ ...originalInput, messages: value }, metricModel),
          );
          if (finalFit.trimmed && contextResult.stats) {
            contextResult.stats.messagesRemoved += finalFit.removed;
            contextResult.stats.hardTrimmed = true;
          }
          nextMessages = finalFit.messages;
          if (contextResult.stats) {
            contextResult.stats.estimatedAfter = tokenCounter.estimate(
              { ...originalInput, messages: nextMessages },
              metricModel,
            );
          }
          body.messages = nextMessages;
        }
        trace.event("context_processed", {
          compacted: contextResult.stats?.compacted ?? "not_applicable",
          messages_removed: contextResult.stats?.messagesRemoved ?? 0,
          tool_outputs_elided: contextResult.stats?.toolOutputsElided ?? 0,
          hard_trimmed: contextResult.stats?.hardTrimmed ?? false,
          tools: summarizeAnthropicTools(body),
        });
        const plan = cachePlan(body);
        const affinity = cacheAffinity.lookup(plan.prefixHash);
        const oaiReq = anthropicToOpenAIRequest(body, cfg.models);
        normalizeOpenAIToolSchemas(oaiReq);
        const cacheEligible =
          cacheAffinity.enabled &&
          plan.prefixHash !== undefined &&
          oaiReq.prompt_cache_key !== undefined;
        if (cacheEligible) oaiReq.prompt_cache_key = plan.prefixHash;
        trace.event("upstream_request_prepared", {
          model: oaiReq.model,
          tools: summarizeOpenAITools(oaiReq),
          cache_breakpoints: plan.breakpoints,
          cache_affinity: cacheEligible ? affinity.status : "not_applied",
        });
        if (requiresToolCalling(body) && !toolCallingCapable(oaiReq.model, cfg.capabilities)) {
          trace.event("request_rejected", {
            reason: "tool_calling_not_declared",
            model: requestedModel,
            duration_ms: Math.round(performance.now() - startedAt),
          });
          return err(
            400,
            "invalid_request_error",
            `modelo ${requestedModel} não declara tool_calling (ver [capabilities] em config.toml); recusando request com tools/tool_result para evitar 400 opaco do upstream`,
            trace.id,
          );
        }
        if (contextResult.stats)
          contextMetrics.record(
            metricModel,
            contextResult.stats,
            memoryTokens,
            cacheStrategyFor(oaiReq.model),
          );
        const target = resolveProvider(oaiReq.model, providerConfig, providerKeys);
        cacheAffinity.remember(plan.prefixHash, target);
        oaiReq.model = target.model;

        let upstream: Response | null = null;
        const MAX_ATTEMPTS = 3;
        let attempt = 0;
        const upstreamStartedAt = performance.now();
        while (attempt < MAX_ATTEMPTS) {
          attempt++;
          try {
            upstream = await fetch(`${target.baseUrl}/chat/completions`, {
              method: "POST",
              headers: target.headers,
              body: JSON.stringify(oaiReq),
            });

            if (upstream.ok || (upstream.status !== 429 && upstream.status < 500)) break;
          } catch (e) {
            trace.event("upstream_error", {
              error_type: e instanceof Error ? e.name : "unknown",
              attempt,
              duration_ms: Math.round(performance.now() - upstreamStartedAt),
            });
            if (attempt >= MAX_ATTEMPTS)
              return err(
                502,
                "api_error",
                `upstream inacessível após ${MAX_ATTEMPTS} tentativas: ${String(e)}`,
                trace.id,
              );
          }
          if (attempt < MAX_ATTEMPTS)
            await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
        }

        if (!upstream) {
          return err(502, "api_error", "upstream não respondeu após as tentativas", trace.id);
        }

        trace.event("upstream_response", {
          status: upstream.status,
          duration_ms: Math.round(performance.now() - upstreamStartedAt),
        });
        if (!upstream.ok) {
          const detail = upstreamErrorReason((await upstream.text()).slice(0, 500));
          const availability = modelAvailability.markFailure(target, upstream.status, detail);
          if (availability.status === "permanent_unavailable") {
            trace.event("model_removed_from_catalog", {
              model: requestedModel,
              provider: target.name,
              upstream_model: target.model,
              status: upstream.status,
              reason: detail,
            });
            log(
              `modelo removido do catálogo: ${requestedModel} → ${target.name}:${target.model} (HTTP ${upstream.status}): ${detail}`,
            );
          }
          trace.event("request_failed", {
            model: requestedModel,
            status: upstream.status,
            duration_ms: Math.round(performance.now() - startedAt),
          });
          return err(upstream.status, errType(upstream.status), `upstream: ${detail}`, trace.id);
        }

        if (wantStream && upstream.body) {
          const gen = streamAnthropic(upstream.body, requestedModel, (usage) => {
            tokenCounter.calibrate(metricModel, body, usage.inputTokens);
            contextMetrics.actualUsage(
              metricModel,
              usage.inputTokens,
              usage.cachedTokens,
              usage.cacheWriteTokens,
              usage.outputTokens,
            );
            modelAvailability.markAvailable(target);
            trace.event("request_completed", {
              stream: true,
              duration_ms: Math.round(performance.now() - startedAt),
              usage,
            });
          });
          const encoder = new TextEncoder();
          const out = new ReadableStream<Uint8Array>({
            async pull(controller) {
              try {
                const { value, done } = await gen.next();
                if (done) {
                  controller.close();
                  return;
                }
                controller.enqueue(encoder.encode(value));
              } catch (e) {
                trace.event("stream_error", {
                  error_type: e instanceof Error ? e.name : "unknown",
                  duration_ms: Math.round(performance.now() - startedAt),
                });
                controller.enqueue(
                  encoder.encode(
                    `event: error\ndata: ${JSON.stringify({
                      type: "error",
                      error: { type: "api_error", message: String(e) },
                    })}\n\n`,
                  ),
                );
                controller.close();
              }
            },
          });
          return new Response(out, {
            headers: {
              "x-shim-trace-id": trace.id,
              "content-type": "text/event-stream; charset=utf-8",
              "cache-control": "no-cache",
              connection: "keep-alive",
            },
          });
        }

        const j: unknown = await upstream.json();
        if (isObj(j) && isObj(j.usage)) {
          const actual = Number(j.usage.prompt_tokens) || 0;
          const output = Number(j.usage.completion_tokens) || 0;
          const details = isObj(j.usage.prompt_tokens_details) ? j.usage.prompt_tokens_details : {};
          const cached = Number(details.cached_tokens) || 0;
          const written =
            Number(details.cache_creation_tokens) ||
            Number(j.usage.cache_creation_input_tokens) ||
            0;
          tokenCounter.calibrate(metricModel, body, actual);
          contextMetrics.actualUsage(metricModel, actual, cached, written, output);
        }
        modelAvailability.markAvailable(target);
        const response = openAIToAnthropicResponse(isObj(j) ? j : {}, requestedModel);
        trace.event("response_translated", {
          stream: false,
          tools: summarizeAnthropicTools({
            messages: [{ role: "assistant", content: response.content }],
          }),
          duration_ms: Math.round(performance.now() - startedAt),
        });
        return Response.json(response, { headers: { "x-shim-trace-id": trace.id } });
      }

      return err(404, "not_found_error", `sem rota para ${req.method} ${url.pathname}`);
    },
  });

  log(
    `hx shim  →  ${cfg.upstream.baseUrl}   (chave via $${cfg.upstream.apiKeyEnv})\n` +
      `          escutando http://${cfg.server.host}:${server.port}\n` +
      `          aliases de modelo: ${
        Object.keys(cfg.models).length > 0 ? JSON.stringify(cfg.models) : "(nenhum — passa direto)"
      }`,
  );

  return { port: server.port ?? 0, stop: () => server.stop(true) };
}
