import { toolCallingCapable } from "./capabilities.ts";
import type { Config } from "./config.ts";

export interface Features {
  toolCalling: boolean;
  vision: boolean;
  streaming: boolean;
}

export function resolveRoute(requestedModel: string, features: Features, config: Config): string {
  const routes = config.routes ?? [];
  const requestedRoute = routes.find((route) => matchesModel(requestedModel, route.model));
  if (!requestedRoute || canSupport(requestedModel, features, requestedRoute.features, config))
    return requestedModel;

  for (const candidate of requestedRoute.fallback ?? []) {
    const candidateRoute = routes.find((route) => matchesModel(candidate, route.model));
    if (candidateRoute && canSupport(candidate, features, candidateRoute.features, config))
      return candidate;
  }
  return requestedModel;
}

function matchesModel(requested: string, pattern: string): boolean {
  if (pattern.endsWith("*")) {
    const prefix = pattern.slice(0, -1);
    return requested.startsWith(prefix);
  }
  return requested === pattern;
}

function canSupport(
  model: string,
  features: Features,
  supported: string[],
  config: Config,
): boolean {
  if (
    features.toolCalling &&
    (!supported.includes("tool_calling") || !toolCallingCapable(model, config.capabilities))
  )
    return false;
  if (features.vision && !supported.includes("vision")) return false;
  if (features.streaming && !supported.includes("streaming")) return false;
  return true;
}
