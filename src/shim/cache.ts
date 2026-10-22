import { createHash } from "node:crypto";
import type { ResolvedProvider } from "./provider.ts";
import { isObj } from "./util.ts";

export interface CacheConfig {
  enabled: boolean;
  affinityTtlMs: number;
  maxEntries: number;
}

export interface CachePlan {
  prefixHash?: string;
  breakpoints: number;
}

export interface CacheAffinityResult {
  status: "disabled" | "not_cacheable" | "miss" | "hit";
  target?: string;
}

export function cachePlan(body: Record<string, unknown>): CachePlan {
  const prefix = cachePrefix(body);
  if (!prefix) return { breakpoints: 0 };
  return {
    prefixHash: createHash("sha256").update(JSON.stringify(prefix)).digest("hex"),
    breakpoints: prefix.breakpoints,
  };
}

interface CachePrefix {
  system?: unknown;
  tools?: unknown;
  messages?: unknown[];
  breakpoints: number;
}

function cachePrefix(body: Record<string, unknown>): CachePrefix | undefined {
  const systemBreakpoints = countBreakpoints(body.system);
  const toolBreakpoints = countBreakpoints(body.tools);
  const messageBreakpoints = countMessageBreakpoints(body.messages);
  const breakpoints = systemBreakpoints + toolBreakpoints + messageBreakpoints;
  if (breakpoints === 0) return undefined;

  const prefix: CachePrefix = { breakpoints };
  if (messageBreakpoints > 0) {
    prefix.system = body.system;
    prefix.tools = body.tools;
    prefix.messages = prefixMessages(body.messages as unknown[]);
  } else if (toolBreakpoints > 0) {
    prefix.system = body.system;
    prefix.tools = prefixList(body.tools);
  } else {
    prefix.system = prefixList(body.system);
  }
  return prefix;
}

function countBreakpoints(values: unknown): number {
  return Array.isArray(values)
    ? values.filter(hasBreakpoint).length
    : hasBreakpoint(values)
      ? 1
      : 0;
}

function countMessageBreakpoints(messages: unknown): number {
  if (!Array.isArray(messages)) return 0;
  return messages.reduce((count, message) => {
    if (!isObj(message)) return count;
    return count + (hasBreakpoint(message) ? 1 : 0) + countBreakpoints(message.content);
  }, 0);
}

function prefixList(values: unknown): unknown {
  if (!Array.isArray(values)) return values;
  let lastBreakpoint = -1;
  for (let index = 0; index < values.length; index += 1) {
    if (hasBreakpoint(values[index])) lastBreakpoint = index;
  }
  return lastBreakpoint < 0 ? values : values.slice(0, lastBreakpoint + 1);
}

function prefixMessages(messages: unknown[]): unknown[] {
  let lastMessage = -1;
  let lastBlock = -1;
  for (let messageIndex = 0; messageIndex < messages.length; messageIndex += 1) {
    const message = messages[messageIndex];
    if (!isObj(message)) continue;
    if (hasBreakpoint(message)) {
      lastMessage = messageIndex;
      lastBlock = -1;
    }
    if (!Array.isArray(message.content)) continue;
    for (let blockIndex = 0; blockIndex < message.content.length; blockIndex += 1) {
      if (hasBreakpoint(message.content[blockIndex])) {
        lastMessage = messageIndex;
        lastBlock = blockIndex;
      }
    }
  }
  if (lastMessage < 0) return messages;
  const prefix = messages.slice(0, lastMessage + 1);
  if (lastBlock >= 0 && isObj(prefix[lastMessage])) {
    const message = prefix[lastMessage] as Record<string, unknown>;
    prefix[lastMessage] = {
      ...message,
      content: (message.content as unknown[]).slice(0, lastBlock + 1),
    };
  }
  return prefix;
}

function hasBreakpoint(value: unknown): boolean {
  return isObj(value) && isObj(value.cache_control) && value.cache_control.type === "ephemeral";
}

export class CacheAffinity {
  private readonly entries = new Map<string, { target: string; expiresAt: number }>();
  private readonly now: () => number;

  constructor(
    private readonly config: CacheConfig,
    now: () => number = Date.now,
  ) {
    this.now = now;
  }

  get enabled(): boolean {
    return this.config.enabled;
  }

  lookup(prefixHash: string | undefined): CacheAffinityResult {
    if (!this.config.enabled) return { status: "disabled" };
    if (!prefixHash) return { status: "not_cacheable" };
    const entry = this.entries.get(prefixHash);
    if (!entry || entry.expiresAt <= this.now()) {
      if (entry) this.entries.delete(prefixHash);
      return { status: "miss" };
    }
    return { status: "hit", target: entry.target };
  }

  remember(prefixHash: string | undefined, target: Pick<ResolvedProvider, "name" | "model">): void {
    if (!this.config.enabled || !prefixHash) return;
    this.entries.delete(prefixHash);
    this.entries.set(prefixHash, {
      target: `${target.name}:${target.model}`,
      expiresAt: this.now() + this.config.affinityTtlMs,
    });
    while (this.entries.size > this.config.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }
}
