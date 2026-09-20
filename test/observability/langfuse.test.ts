// paridade: reference/tests/test_observability.py
import { expect, test } from "bun:test";
import {
  type LangfuseClient,
  LangfuseExporter,
  type LangfuseTrace,
} from "../../src/observability/langfuse.ts";

type TraceArgs = Parameters<LangfuseClient["trace"]>[0];
type GenArgs = Parameters<LangfuseTrace["generation"]>[0];
type UpdateArgs = Parameters<LangfuseTrace["update"]>[0];

function fakeClient() {
  const calls: string[] = [];
  const traceArgs: TraceArgs[] = [];
  const genArgs: GenArgs[] = [];
  const updateArgs: UpdateArgs[] = [];
  const trace: LangfuseTrace = {
    generation: (a) => {
      genArgs.push(a);
      calls.push(`gen:${a.name}:${a.model}`);
    },
    update: (a) => {
      updateArgs.push(a);
      calls.push(`update:${String(a.output)}`);
    },
  };
  const client: LangfuseClient = {
    trace: (a) => {
      traceArgs.push(a);
      calls.push(`trace:${String(a.input)}`);
      return trace;
    },
    flush: () => {
      calls.push("flush");
    },
  };
  return { client, calls, traceArgs, genArgs, updateArgs };
}

test("subscriber espelha run_start / llm_call / run_end na ordem certa", () => {
  const { client, calls, traceArgs } = fakeClient();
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
  expect(traceArgs[0]?.id).toBe("r1");
});

test("subscriber mapeia os campos rec.* nos payloads de trace/generation/update", () => {
  const { client, traceArgs, genArgs, updateArgs } = fakeClient();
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
    input: [{ role: "user", content: "faça X" }],
    output: "feito",
  });
  sub({ kind: "run_end", runId: "r1", outcome: "completed", spend: { usd: 0.001 } });

  expect(traceArgs).toHaveLength(1);
  expect(traceArgs[0]?.input).toBe("faça X");
  expect(traceArgs[0]?.metadata).toEqual({ runId: "r1" });

  expect(genArgs).toHaveLength(1);
  expect(genArgs[0]?.name).toBe("main#2");
  expect(genArgs[0]?.model).toBe("m");
  expect(genArgs[0]?.input).toEqual([{ role: "user", content: "faça X" }]);
  expect(genArgs[0]?.output).toBe("feito");
  expect(genArgs[0]?.usage).toEqual({ input: 100, output: 20 });
  expect(genArgs[0]?.metadata).toEqual({ usdEstimado: 0.001 });

  expect(updateArgs).toHaveLength(1);
  expect(updateArgs[0]?.output).toBe("completed");
  expect(updateArgs[0]?.metadata).toEqual({ usd: 0.001 });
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

test("subscriber espelha agentic_run_start / llm_call / agentic_run_end (ADR-0006)", () => {
  const { client, calls } = fakeClient();
  const sub = new LangfuseExporter(client).subscriber;
  sub({ kind: "agentic_run_start", runId: "r2", task: "delegue Y" });
  sub({
    kind: "llm_call",
    runId: "r2",
    agent: "manager",
    iteration: 1,
    model: "m",
    inTokens: 50,
    outTokens: 10,
    usd: 0.0005,
  });
  sub({ kind: "agentic_run_end", runId: "r2", outcome: "completed", spend: { usd: 0.0005 } });
  expect(calls).toEqual(["trace:delegue Y", "gen:manager#1:m", "update:completed", "flush"]);
});

test("run_start e agentic_run_start abrem traces independentes por runId", () => {
  const { client, calls } = fakeClient();
  const sub = new LangfuseExporter(client).subscriber;
  sub({ kind: "run_start", runId: "det", task: "X" });
  sub({ kind: "agentic_run_start", runId: "ag", task: "Y" });
  sub({
    kind: "llm_call",
    runId: "ag",
    agent: "manager",
    iteration: 1,
    model: "m",
    inTokens: 1,
    outTokens: 1,
    usd: 0,
  });
  sub({ kind: "run_end", runId: "det", outcome: "completed", spend: {} });
  sub({ kind: "agentic_run_end", runId: "ag", outcome: "completed", spend: {} });
  expect(calls).toEqual([
    "trace:X",
    "trace:Y",
    "gen:manager#1:m",
    "update:completed",
    "flush",
    "update:completed",
    "flush",
  ]);
});

test("evento não mapeado é ignorado", () => {
  const { client, calls } = fakeClient();
  const sub = new LangfuseExporter(client).subscriber;
  sub({ kind: "tool_call", tool: "grep" });
  expect(calls).toEqual([]);
});

test("llm_error cria generation com contexto e ignora emissão duplicada", () => {
  const { client, genArgs } = fakeClient();
  const sub = new LangfuseExporter(client).subscriber;
  const error = {
    kind: "llm_error",
    runId: "r1",
    agent: "main",
    iteration: 3,
    model: "m",
    input: [{ role: "user", content: "faça X" }],
    message: "rate limit",
  };

  sub({ kind: "run_start", runId: "r1", task: "faça X" });
  sub(error);
  sub({ kind: "llm_error", runId: "r1", message: "rate limit" });

  expect(genArgs).toEqual([
    {
      name: "main#3",
      model: "m",
      input: [{ role: "user", content: "faça X" }],
      output: { error: "rate limit" },
      usage: { input: 0, output: 0 },
      metadata: { error: true, usdEstimado: 0 },
    },
  ]);
});
