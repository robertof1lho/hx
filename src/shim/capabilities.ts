import { providerFamily } from "./tokenizer.ts";
import { isObj } from "./util.ts";

export interface Capabilities {
  toolCalling: boolean;
  vision: boolean;
  streaming: boolean;
  jsonSchema: boolean;
  searchFetch: boolean;
}

export interface CapabilitiesConfig {
  toolCalling: string[];
  noToolCalling: string[];
}

const BASE_CAPABILITIES: Record<string, Capabilities> = {
  anthropic: {
    toolCalling: true,
    vision: true,
    streaming: true,
    jsonSchema: true,
    searchFetch: true,
  },
  openai: { toolCalling: true, vision: true, streaming: true, jsonSchema: true, searchFetch: true },
  gemini: { toolCalling: true, vision: true, streaming: true, jsonSchema: true, searchFetch: true },
  nvidia: {
    toolCalling: false,
    vision: false,
    streaming: true,
    jsonSchema: false,
    searchFetch: false,
  },
  openrouter: {
    toolCalling: true,
    vision: true,
    streaming: true,
    jsonSchema: true,
    searchFetch: false,
  },
  other: {
    toolCalling: false,
    vision: false,
    streaming: true,
    jsonSchema: false,
    searchFetch: false,
  },
};

export function capabilitiesOf(model: string, cfgCapabilities?: CapabilitiesConfig): Capabilities {
  const family = providerFamily(model);
  const base: Capabilities = BASE_CAPABILITIES[family] ??
    BASE_CAPABILITIES.other ?? {
      toolCalling: false,
      vision: false,
      streaming: true,
      jsonSchema: false,
      searchFetch: false,
    };
  const caps: Capabilities = { ...base };

  if (cfgCapabilities) {
    if (cfgCapabilities.noToolCalling.some((pattern) => modelMatch(model, pattern))) {
      caps.toolCalling = false;
    } else if (cfgCapabilities.toolCalling.some((pattern) => modelMatch(model, pattern))) {
      caps.toolCalling = true;
    }
  }

  return caps;
}

function modelMatch(model: string, pattern: string): boolean {
  if (pattern.endsWith("*")) {
    return model.startsWith(pattern.slice(0, -1));
  }
  return model === pattern;
}

export function toolCallingCapable(model: string, cfgCapabilities?: CapabilitiesConfig): boolean {
  return capabilitiesOf(model, cfgCapabilities).toolCalling;
}

export function requiresToolCalling(payload: unknown): boolean {
  if (!isObj(payload)) return false;
  if (Array.isArray(payload.tools) && payload.tools.length > 0) return true;
  if (payload.tool_choice) return true;
  if (Array.isArray(payload.messages)) {
    for (const msg of payload.messages) {
      if (isObj(msg) && Array.isArray(msg.content)) {
        for (const part of msg.content) {
          if (isObj(part) && part.type === "tool_result") return true;
        }
      }
    }
  }
  return false;
}
