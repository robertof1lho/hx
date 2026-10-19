import { expect, test } from "bun:test";
import { ContextMetrics } from "../../src/shim/context-metrics.ts";

test("agrega economia, memória, cache e uso real", () => {
  const metrics = new ContextMetrics();
  metrics.record(
    "gpt-x",
    {
      estimatedBefore: 100,
      estimatedAfter: 60,
      toolOutputsElided: 2,
      messagesRemoved: 3,
      compacted: "full",
    },
    5,
    "openai-prompt-cache-key",
  );
  metrics.memoryQuery(true);
  metrics.tokenCount(true);
  metrics.actualUsage("gpt-x", 64, 20, 10);
  expect(metrics.snapshot()).toMatchObject({
    requests: 1,
    estimatedTokensSaved: 40,
    memoryHits: 1,
    fullcompactions: 1,
    exactTokenCounts: 1,
    cacheHits: 1,
    cacheReadTokens: 20,
    cacheWrites: 1,
    cacheWriteTokens: 10,
    lastEstimatedTokensBefore: 100,
    lastEstimatedTokensAfter: 65,
    peakEstimatedTokensBefore: 100,
    lastModel: "gpt-x",
    models: {
      "gpt-x": { actualInputTokens: 64, cacheReadTokens: 20, cacheWriteTokens: 10 },
    },
  });
});
