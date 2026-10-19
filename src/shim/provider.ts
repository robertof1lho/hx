export const OPENROUTER_FREE_MODELS = [
  "inclusionai/ling-3.0-flash-vl:free",
  "inclusionai/ling-3.0-flash-sante:free",
  "inclusionai/ling-3.0-flash-fin:free",
  "nvidia/nemotron-3.5-lightning:free",
  "thinkingmachines/inkling-small:free",
  "thinkingmachines/inkling:free",
  "nvidia/nemotron-3-ultra-550b-a55b:free",
  "google/gemma-4-26b-a4b-it:free",
  "google/gemma-4-31b-it:free",
  "nvidia/nemotron-3-super-120b-a12b:free",
] as const;

export interface ProviderConfig {
  upstream: { baseUrl: string };
  nvidia?: { enabled: boolean; baseUrl: string };
  openrouter?: {
    enabled: boolean;
    baseUrl: string;
    siteUrl?: string;
    appName?: string;
  };
}

export interface ProviderKeys {
  upstream: string;
  nvidia?: string;
  openrouter?: string;
}

export interface ResolvedProvider {
  name: "upstream" | "nvidia" | "openrouter";
  baseUrl: string;
  key: string;
  model: string;
  headers: Record<string, string>;
}

export function isOpenRouterModel(model: string): boolean {
  return model === "openrouter/free" || model.startsWith("openrouter-");
}

export function isOpenRouterFreeModel(model: string): boolean {
  return (
    model === "openrouter/free" || (model.startsWith("openrouter-") && model.endsWith(":free"))
  );
}

export function resolveProvider(
  requestedModel: string,
  config: ProviderConfig,
  keys: ProviderKeys,
): ResolvedProvider {
  if (isOpenRouterFreeModel(requestedModel) && config.openrouter?.enabled && keys.openrouter) {
    const model =
      requestedModel === "openrouter/free"
        ? requestedModel
        : requestedModel.slice("openrouter-".length);
    return openRouterTarget(model, config.openrouter, keys.openrouter);
  }

  if (requestedModel.startsWith("nvidia-") && config.nvidia?.enabled && keys.nvidia) {
    return {
      name: "nvidia",
      baseUrl: stripTrailingSlash(config.nvidia.baseUrl),
      key: keys.nvidia,
      model: requestedModel.slice("nvidia-".length),
      headers: bearerHeaders(keys.nvidia),
    };
  }

  return {
    name: "upstream",
    baseUrl: stripTrailingSlash(config.upstream.baseUrl),
    key: keys.upstream,
    model: requestedModel,
    headers: bearerHeaders(keys.upstream),
  };
}

function openRouterTarget(
  model: string,
  config: NonNullable<ProviderConfig["openrouter"]>,
  key: string,
): ResolvedProvider {
  const headers = bearerHeaders(key);
  if (config.siteUrl) headers["http-referer"] = config.siteUrl;
  if (config.appName) headers["x-title"] = config.appName;
  return {
    name: "openrouter",
    baseUrl: stripTrailingSlash(config.baseUrl),
    key,
    model,
    headers,
  };
}

function bearerHeaders(key: string): Record<string, string> {
  return {
    authorization: `Bearer ${key}`,
    "content-type": "application/json",
  };
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, "");
}
