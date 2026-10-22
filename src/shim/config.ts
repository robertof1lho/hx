import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { CapabilitiesConfig } from "./capabilities.ts";
import type { MemoryConfig } from "./memory.ts";
import { isObj } from "./util.ts";

/** Sobe o upstream (CLIProxy) sozinho se ele não estiver de pé quando o shim inicia. */
export interface AutostartConfig {
  enabled: boolean;
  /** argv: [binário, ...args]. Vazio = não faz nada mesmo com enabled. */
  command: string[];
  /** diretório de trabalho do processo; "" = herda o do shim. */
  cwd: string;
  /** arquivo pra onde stdout/stderr do processo vão (append); "" = descarta. */
  log: string;
  /** quanto esperar o upstream responder depois de subir, em ms. */
  readyTimeoutMs: number;
}

export interface Route {
  model: string;
  features: string[];
  fallback?: string[];
}

export interface Config {
  upstream: { baseUrl: string; apiKeyEnv: string; autostart: AutostartConfig };
  nvidia?: { enabled: boolean; baseUrl: string; apiKeyEnv: string };
  openrouter?: {
    enabled: boolean;
    baseUrl: string;
    apiKeyEnv: string;
    siteUrl: string;
    appName: string;
  };
  server: { port: number; host: string };
  management?: { baseUrl: string; keyEnv: string; authIndex: string; usageUrl: string };
  /** <nome que o Claude Code manda> -> <nome que o CLIProxy espera>. */
  models: Record<string, string>;
  routes?: Route[];
  /** Declaração de capacidades por padrão de modelo (tool calling etc.). */
  capabilities?: CapabilitiesConfig;
  modelHealth?: {
    cooldownMs: number;
    probeTimeoutMs: number;
  };
  context?: {
    maxInputTokens: number;
    keepRecentTokens: number;
    microcompactAt: number;
    fullcompactAt: number;
    exactCountAt: number;
    countTimeoutMs: number;
  };
  memory?: MemoryConfig;
  cache?: { enabled: boolean; affinityTtlMs: number; maxEntries: number };
  /** Tracing estrutural local de requests; nunca persiste conteúdo de prompts. */
  observability?: { enabled: boolean; log: string };
  /** Exportação estrutural opcional para Langfuse; credenciais permanecem no ambiente. */
  langfuse?: { enabled: boolean; hostEnv: string; publicKeyEnv: string; secretKeyEnv: string };
}

const DEFAULT_AUTOSTART: AutostartConfig = {
  enabled: false,
  command: [],
  cwd: "",
  log: "",
  readyTimeoutMs: 15_000,
};

const DEFAULTS: Config = {
  upstream: {
    baseUrl: "http://127.0.0.1:8317/v1",
    apiKeyEnv: "CLIPROXY_KEY",
    autostart: DEFAULT_AUTOSTART,
  },
  nvidia: {
    enabled: false,
    baseUrl: "https://integrate.api.nvidia.com/v1",
    apiKeyEnv: "NVIDIA_API_KEY",
  },
  openrouter: {
    enabled: false,
    baseUrl: "https://openrouter.ai/api/v1",
    apiKeyEnv: "OPENROUTER_API_KEY",
    siteUrl: "",
    appName: "anthropic-shim",
  },
  server: { port: 8788, host: "127.0.0.1" },
  management: {
    baseUrl: "http://127.0.0.1:8317",
    keyEnv: "CLIPROXY_MANAGEMENT_KEY",
    authIndex: "0",
    usageUrl: "https://api.anthropic.com/api/oauth/usage",
  },
  models: {},
  routes: [],
  capabilities: {
    toolCalling: [],
    noToolCalling: ["deepseek-*", "gpt-image-*", "gemini-3.1-flash-image"],
  },
  modelHealth: {
    cooldownMs: 5 * 60_000,
    probeTimeoutMs: 8_000,
  },
  context: {
    maxInputTokens: 120_000,
    keepRecentTokens: 20_000,
    microcompactAt: 0.6,
    fullcompactAt: 0.8,
    exactCountAt: 0.5,
    countTimeoutMs: 3_000,
  },
  memory: {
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
  },
  cache: {
    enabled: false,
    affinityTtlMs: 5 * 60_000,
    maxEntries: 1_024,
  },
  observability: {
    enabled: false,
    log: "",
  },
  langfuse: {
    enabled: false,
    hostEnv: "LANGFUSE_HOST",
    publicKeyEnv: "LANGFUSE_PUBLIC_KEY",
    secretKeyEnv: "LANGFUSE_SECRET_KEY",
  },
};

export async function loadConfig(path = "config.toml"): Promise<Config> {
  const abs = resolve(path);
  if (!existsSync(abs)) return DEFAULTS;
  const mod = (await import(pathToFileURL(abs).href, { with: { type: "toml" } })) as {
    default: unknown;
  };
  const raw = isObj(mod.default) ? mod.default : {};
  const up = isObj(raw.upstream) ? raw.upstream : {};
  const as = isObj(up.autostart) ? up.autostart : {};
  const sv = isObj(raw.server) ? raw.server : {};
  const nv = isObj(raw.nvidia) ? raw.nvidia : {};
  const or = isObj(raw.openrouter) ? raw.openrouter : {};
  const mg = isObj(raw.management) ? raw.management : {};
  const md: Record<string, string> = {};
  const routes: Route[] = [];

  if (Array.isArray(raw.routes)) {
    for (const r of raw.routes) {
      if (isObj(r) && typeof r.model === "string" && Array.isArray(r.features)) {
        routes.push({
          model: r.model,
          features: r.features.map(String),
          fallback: Array.isArray(r.fallback) ? r.fallback.map(String) : [],
        });
      }
    }
  }

  const cx = isObj(raw.context) ? raw.context : {};
  const mm = isObj(raw.memory) ? raw.memory : {};
  const cp = isObj(raw.capabilities) ? raw.capabilities : {};
  const mh = isObj(raw.model_health) ? raw.model_health : {};
  const ca = isObj(raw.cache) ? raw.cache : {};
  const ob = isObj(raw.observability) ? raw.observability : {};
  const lf = isObj(raw.langfuse) ? raw.langfuse : {};
  if (isObj(raw.models)) {
    for (const [k, v] of Object.entries(raw.models)) {
      if (typeof v === "string") md[k] = v;
    }
  }
  return {
    upstream: {
      baseUrl: String(up.base_url ?? DEFAULTS.upstream.baseUrl).replace(/\/+$/, ""),
      apiKeyEnv: String(up.api_key_env ?? DEFAULTS.upstream.apiKeyEnv),
      autostart: {
        enabled: as.enabled === true,
        command: Array.isArray(as.command) ? as.command.map(String) : [],
        cwd: String(as.cwd ?? ""),
        log: String(as.log ?? ""),
        readyTimeoutMs: num(as.ready_timeout_ms) || DEFAULT_AUTOSTART.readyTimeoutMs,
      },
    },
    nvidia: {
      enabled: nv.enabled === true,
      baseUrl: String(nv.base_url ?? DEFAULTS.nvidia!.baseUrl).replace(/\/+$/, ""),
      apiKeyEnv: String(nv.api_key_env ?? DEFAULTS.nvidia!.apiKeyEnv),
    },
    openrouter: {
      enabled: or.enabled === true,
      baseUrl: String(or.base_url ?? DEFAULTS.openrouter!.baseUrl).replace(/\/+$/, ""),
      apiKeyEnv: String(or.api_key_env ?? DEFAULTS.openrouter!.apiKeyEnv),
      siteUrl: String(or.site_url ?? DEFAULTS.openrouter!.siteUrl),
      appName: String(or.app_name ?? DEFAULTS.openrouter!.appName),
    },
    server: {
      port: num(sv.port) || DEFAULTS.server.port,
      host: String(sv.host ?? DEFAULTS.server.host),
    },
    management: {
      baseUrl: String(mg.base_url ?? DEFAULTS.management!.baseUrl).replace(/\/+$/, ""),
      keyEnv: String(mg.key_env ?? DEFAULTS.management!.keyEnv),
      authIndex: String(mg.auth_index ?? DEFAULTS.management!.authIndex),
      usageUrl: String(mg.usage_url ?? DEFAULTS.management!.usageUrl),
    },
    models: md,
    routes,
    capabilities: {
      toolCalling: Array.isArray(cp.tool_calling) ? cp.tool_calling.map(String) : [],
      noToolCalling: Array.isArray(cp.no_tool_calling) ? cp.no_tool_calling.map(String) : [],
    },
    modelHealth: {
      cooldownMs: num(mh.cooldown_ms) || DEFAULTS.modelHealth!.cooldownMs,
      probeTimeoutMs: num(mh.probe_timeout_ms) || DEFAULTS.modelHealth!.probeTimeoutMs,
    },
    context: {
      maxInputTokens: num(cx.max_input_tokens) || DEFAULTS.context!.maxInputTokens,
      keepRecentTokens: num(cx.keep_recent_tokens) || DEFAULTS.context!.keepRecentTokens,
      microcompactAt: num(cx.microcompact_at) || DEFAULTS.context!.microcompactAt,
      fullcompactAt: num(cx.fullcompact_at) || DEFAULTS.context!.fullcompactAt,
      exactCountAt: num(cx.exact_count_at) || DEFAULTS.context!.exactCountAt,
      countTimeoutMs: num(cx.count_timeout_ms) || DEFAULTS.context!.countTimeoutMs,
    },
    memory: {
      enabled: mm.enabled === true,
      baseUrl: String(mm.base_url ?? DEFAULTS.memory!.baseUrl),
      authTokenEnv: String(mm.auth_token_env ?? DEFAULTS.memory!.authTokenEnv),
      project: String(mm.project ?? DEFAULTS.memory!.project),
      maxResults: num(mm.max_results) || DEFAULTS.memory!.maxResults,
      maxChars: num(mm.max_chars) || DEFAULTS.memory!.maxChars,
      timeoutMs: num(mm.timeout_ms) || DEFAULTS.memory!.timeoutMs,
      minQueryChars: num(mm.min_query_chars) || DEFAULTS.memory!.minQueryChars,
      cacheMaxEntries: num(mm.cache_max_entries) || DEFAULTS.memory!.cacheMaxEntries,
      cacheTtlMs: num(mm.cache_ttl_ms) || DEFAULTS.memory!.cacheTtlMs,
      negativeCacheTtlMs: num(mm.negative_cache_ttl_ms) || DEFAULTS.memory!.negativeCacheTtlMs,
      maxConcurrent: num(mm.max_concurrent) || DEFAULTS.memory!.maxConcurrent,
      breakerThreshold: num(mm.breaker_threshold) || DEFAULTS.memory!.breakerThreshold,
      breakerCooldownMs: num(mm.breaker_cooldown_ms) || DEFAULTS.memory!.breakerCooldownMs,
      breakerMaxCooldownMs:
        num(mm.breaker_max_cooldown_ms) || DEFAULTS.memory!.breakerMaxCooldownMs,
      maxResponseBytes: num(mm.max_response_bytes) || DEFAULTS.memory!.maxResponseBytes,
    },
    cache: {
      enabled: ca.enabled === true,
      affinityTtlMs: num(ca.affinity_ttl_ms) || DEFAULTS.cache!.affinityTtlMs,
      maxEntries: num(ca.max_entries) || DEFAULTS.cache!.maxEntries,
    },
    observability: {
      enabled: ob.enabled === true,
      log: String(ob.log ?? DEFAULTS.observability!.log),
    },
    langfuse: {
      enabled: lf.enabled === true,
      hostEnv: String(lf.host_env ?? DEFAULTS.langfuse!.hostEnv),
      publicKeyEnv: String(lf.public_key_env ?? DEFAULTS.langfuse!.publicKeyEnv),
      secretKeyEnv: String(lf.secret_key_env ?? DEFAULTS.langfuse!.secretKeyEnv),
    },
  };
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}
