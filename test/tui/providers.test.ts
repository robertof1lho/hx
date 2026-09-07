import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  LocalMetricsProvider,
  LocalSessionProvider,
  ShimContextMetricsProvider,
} from "../../src/tui/providers.ts";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "hx-tui-"));
  const run = join(root, "20260904T090000-demo");
  mkdirSync(run);
  writeFileSync(
    join(run, "events.jsonl"),
    `${JSON.stringify({ ts: 1_788_480_000, kind: "run_start", task: "corrigir dashboard" })}\n${JSON.stringify({ ts: 1_788_480_001, kind: "agent_start", agent: "manager" })}\n${JSON.stringify({ ts: 1_788_480_002, kind: "llm_call", model: "modelo-a", inTokens: 12, outTokens: 8, usd: 0.01 })}\n${JSON.stringify({ ts: 1_788_480_003, kind: "run_end", outcome: "completed" })}\n`,
    "utf8",
  );
  return { root, run };
}

test("LocalSessionProvider lê runs reais e deriva status/spend", async () => {
  const { root } = fixture();
  try {
    const rows = await new LocalSessionProvider(root).list();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.status).toBe("completed");
    expect(rows[0]?.description).toBe("corrigir dashboard");
    expect(rows[0]?.spend).toMatchObject({ inputTokens: 12, outputTokens: 8, llmCalls: 1 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("LocalSessionProvider ignora runs internos e TUI aberta sem tarefa", async () => {
  const { root } = fixture();
  try {
    const emptyTui = join(root, "tui-sem-tarefa");
    const child = join(root, "subagente-interno");
    mkdirSync(emptyTui);
    mkdirSync(child);
    writeFileSync(
      join(emptyTui, "events.jsonl"),
      `${JSON.stringify({ kind: "session_open", manager: "manager" })}\n`,
    );
    writeFileSync(
      join(child, "events.jsonl"),
      `${JSON.stringify({ kind: "agent_start", agent: "researcher" })}\n${JSON.stringify({ kind: "delegate", task: "pesquisa interna" })}\n`,
    );
    const rows = await new LocalSessionProvider(root).list();
    expect(rows.map((row) => row.id)).toEqual(["20260904T090000-demo"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("LocalMetricsProvider agrega eventos de runs sem inventar limites", async () => {
  const { root } = fixture();
  try {
    const sessions = new LocalSessionProvider(root);
    const overview = await new LocalMetricsProvider(sessions).getOverview();
    expect(overview.totalSessions).toBe(1);
    expect(overview.requests).toBe(1);
    expect(overview.inputTokens).toBe(12);
    expect(overview.models).toEqual([
      { model: "modelo-a", requests: 1, inputTokens: 12, outputTokens: 8 },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("LocalSessionProvider remove apenas a sessão explicitamente selecionada", async () => {
  const { root, run } = fixture();
  try {
    const provider = new LocalSessionProvider(root);
    await provider.delete("20260904T090000-demo");
    expect(existsSync(run)).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("ShimContextMetricsProvider lê economia, memória, tokenizer e cache", async () => {
  const snapshot = {
    requests: 2,
    estimatedTokensBefore: 10_000,
    estimatedTokensAfter: 4_000,
    estimatedTokensSaved: 6_000,
    lastEstimatedTokensBefore: 7_000,
    lastEstimatedTokensAfter: 3_500,
    lastEstimatedTokensSaved: 3_500,
    peakEstimatedTokensBefore: 8_000,
    lastModel: "gpt-5.5",
    toolOutputsElided: 3,
    messagesRemoved: 8,
    microcompactions: 1,
    fullcompactions: 1,
    memoryQueries: 2,
    memoryHits: 1,
    memoryTokensInjected: 120,
    exactTokenCounts: 1,
    tokenCountFallbacks: 1,
    cacheHits: 1,
    cacheReadTokens: 2_000,
    cacheWrites: 1,
    cacheWriteTokens: 500,
    cacheStrategies: { "openai-prompt-cache-key": 2 },
  };
  const server = Bun.serve({ port: 0, fetch: () => Response.json(snapshot) });
  try {
    const result = await new ShimContextMetricsProvider(
      `http://127.0.0.1:${server.port}`,
    ).getOverview();
    expect(result).toEqual(snapshot);
  } finally {
    server.stop(true);
  }
});
