// paridade: reference/tests/test_observability.py
import { expect, test } from "bun:test";
import { type LangfuseClient, LangfuseExporter } from "../../src/observability/langfuse.ts";

function fakeClient() {
  const calls: string[] = [];
  const trace = {
    generation: (a: { name: string; model: string }) => calls.push(`gen:${a.name}:${a.model}`),
    update: (a: { output?: unknown }) => calls.push(`update:${String(a.output)}`),
  };
  const client: LangfuseClient = {
    trace: (a) => {
      calls.push(`trace:${String(a.input)}`);
      return trace;
    },
    flush: () => {
      calls.push("flush");
    },
  };
  return { client, calls };
}

test("subscriber espelha run_start / llm_call / run_end na ordem certa", () => {
  const { client, calls } = fakeClient();
  const sub = new LangfuseExporter(client).subscriber;
  sub({ kind: "run_start", runId: "r1", task: "faça X" });
  sub({
    kind: "llm_call",
    runId: "r1",
    agent: "main",
    iteration: 2,
    model: "m",
    inTokens: 100,
    outTokens: 20,
    usd: 0.001,
  });
  sub({ kind: "run_end", runId: "r1", outcome: "completed", spend: { usd: 0.001 } });
  expect(calls).toEqual(["trace:faça X", "gen:main#2:m", "update:completed", "flush"]);
});

test("llm_call sem run_start correspondente é ignorado (não lança)", () => {
  const { client, calls } = fakeClient();
  const sub = new LangfuseExporter(client).subscriber;
  expect(() =>
    sub({
      kind: "llm_call",
      runId: "desconhecido",
      agent: "a",
      iteration: 1,
      model: "m",
      inTokens: 1,
      outTokens: 1,
      usd: 0,
    }),
  ).not.toThrow();
  expect(calls).toEqual([]);
});

test("evento não mapeado é ignorado", () => {
  const { client, calls } = fakeClient();
  const sub = new LangfuseExporter(client).subscriber;
  sub({ kind: "tool_call", tool: "grep" });
  expect(calls).toEqual([]);
});
