import type { ContextStats } from "./context.ts";

export interface ContextMetricsSnapshot {
  requests: number;
  estimatedTokensBefore: number;
  estimatedTokensAfter: number;
  estimatedTokensSaved: number;
  lastEstimatedTokensBefore: number;
  lastEstimatedTokensAfter: number;
  lastEstimatedTokensSaved: number;
  peakEstimatedTokensBefore: number;
  lastModel: string | null;
  toolOutputsElided: number;
  messagesRemoved: number;
  microcompactions: number;
  fullcompactions: number;
  memoryQueries: number;
  memoryHits: number;
  memoryTokensInjected: number;
  exactTokenCounts: number;
  tokenCountFallbacks: number;
  cacheHits: number;
  cacheReadTokens: number;
  cacheWrites: number;
  cacheWriteTokens: number;
  actualInputTokens: number;
  outputTokens: number;
  lastActualInputTokens: number;
  lastOutputTokens: number;
  cacheStrategies: Record<string, number>;
  models: Record<
    string,
    {
      requests: number;
      before: number;
      after: number;
      actualInputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
      cacheWriteTokens: number;
    }
  >;
}

export class ContextMetrics {
  readonly #snapshot: ContextMetricsSnapshot = {
    requests: 0,
    estimatedTokensBefore: 0,
    estimatedTokensAfter: 0,
    estimatedTokensSaved: 0,
    lastEstimatedTokensBefore: 0,
    lastEstimatedTokensAfter: 0,
    lastEstimatedTokensSaved: 0,
    peakEstimatedTokensBefore: 0,
    lastModel: null,
    toolOutputsElided: 0,
    messagesRemoved: 0,
    microcompactions: 0,
    fullcompactions: 0,
    memoryQueries: 0,
    memoryHits: 0,
    memoryTokensInjected: 0,
    exactTokenCounts: 0,
    tokenCountFallbacks: 0,
    cacheHits: 0,
    cacheReadTokens: 0,
    cacheWrites: 0,
    cacheWriteTokens: 0,
    actualInputTokens: 0,
    outputTokens: 0,
    lastActualInputTokens: 0,
    lastOutputTokens: 0,
    cacheStrategies: {},
    models: {},
  };

  record(model: string, stats: ContextStats, memoryTokens: number, cacheStrategy: string): void {
    const s = this.#snapshot;
    s.requests += 1;
    s.estimatedTokensBefore += stats.estimatedBefore;
    s.estimatedTokensAfter += stats.estimatedAfter + memoryTokens;
    s.estimatedTokensSaved += Math.max(0, stats.estimatedBefore - stats.estimatedAfter);
    s.lastEstimatedTokensBefore = stats.estimatedBefore;
    s.lastEstimatedTokensAfter = stats.estimatedAfter + memoryTokens;
    s.lastEstimatedTokensSaved = Math.max(0, stats.estimatedBefore - stats.estimatedAfter);
    s.peakEstimatedTokensBefore = Math.max(s.peakEstimatedTokensBefore, stats.estimatedBefore);
    s.lastModel = model;
    s.toolOutputsElided += stats.toolOutputsElided;
    s.messagesRemoved += stats.messagesRemoved;
    if (stats.compacted === "micro") s.microcompactions += 1;
    if (stats.compacted === "full") s.fullcompactions += 1;
    s.memoryTokensInjected += memoryTokens;
    s.cacheStrategies[cacheStrategy] = (s.cacheStrategies[cacheStrategy] ?? 0) + 1;
    const row = s.models[model] ?? {
      requests: 0,
      before: 0,
      after: 0,
      actualInputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    };
    row.requests += 1;
    row.before += stats.estimatedBefore;
    row.after += stats.estimatedAfter + memoryTokens;
    s.models[model] = row;
  }

  memoryQuery(hit: boolean): void {
    this.#snapshot.memoryQueries += 1;
    if (hit) this.#snapshot.memoryHits += 1;
  }

  tokenCount(exact: boolean): void {
    if (exact) this.#snapshot.exactTokenCounts += 1;
    else this.#snapshot.tokenCountFallbacks += 1;
  }

  actualUsage(
    model: string,
    inputTokens: number,
    cachedTokens = 0,
    cacheWriteTokens = 0,
    outputTokens = 0,
  ): void {
    const row = this.#snapshot.models[model];
    if (row) {
      row.actualInputTokens += Math.max(0, inputTokens);
      row.outputTokens = (row.outputTokens ?? 0) + Math.max(0, outputTokens);
      row.cacheReadTokens += Math.max(0, cachedTokens);
      row.cacheWriteTokens += Math.max(0, cacheWriteTokens);
    }
    const cached = Math.max(0, cachedTokens);
    this.#snapshot.actualInputTokens += Math.max(0, inputTokens);
    this.#snapshot.outputTokens += Math.max(0, outputTokens);
    this.#snapshot.lastActualInputTokens = Math.max(0, inputTokens);
    this.#snapshot.lastOutputTokens = Math.max(0, outputTokens);
    this.#snapshot.cacheReadTokens += cached;
    if (cached > 0) this.#snapshot.cacheHits += 1;
    const written = Math.max(0, cacheWriteTokens);
    this.#snapshot.cacheWriteTokens += written;
    if (written > 0) this.#snapshot.cacheWrites += 1;
  }

  snapshot(): ContextMetricsSnapshot {
    return structuredClone(this.#snapshot);
  }
}
