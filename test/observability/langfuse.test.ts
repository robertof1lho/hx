// paridade: reference/tests/test_observability.py
import { expect, test } from "bun:test";
import { langfuseTraceId } from "../../src/kernel/llm.ts";
import {
  type LangfuseClient,
  LangfuseExporter,
  type LangfuseGenerationAttributes,
  type LangfuseObservation,
  type LangfuseObservationAttributes,
  type LangfuseRootOptions,
} from "../../src/observability/langfuse.ts";

function fakeClient() {
  const calls: string[] = [];
  const traceArgs: LangfuseObservationAttributes[] = [];
  const genArgs: LangfuseGenerationAttributes[] = [];
  const updateArgs: { output?: unknown; metadata?: unknown }[] = [];
  const traceIO: { input?: unknown; output?: unknown }[] = [];
  const traceAttrs: string[] = [];

  function makeGeneration(name: string, attrs?: LangfuseGenerationAttributes): LangfuseObservation {
    genArgs.push(attrs ?? {});
    calls.push(`gen:${name}:${attrs?.model}`);
    return {
      startObservation: () => makeGeneration(name, attrs),
      update: () => {},
      end: () => {},
    };
  }

  function makeTrace(name: string, attrs?: LangfuseObservationAttributes): LangfuseObservation {
    return {
      startObservation: (genName, genAttrs) => makeGeneration(genName, genAttrs),
      update: (a) => {
        updateArgs.push(a);
        calls.push(`update:${String(a.output)}`);
      },
      setTraceIO: (io) => traceIO.push(io),
      otelSpan: { setAttribute: (k, v) => traceAttrs.push(`${k}=${v}`) },
      end: () => {},
    };
  }

  const traceOpts: (LangfuseRootOptions | undefined)[] = [];
  const client: LangfuseClient = {
    startObservation: (name, attrs, opts) => {
      traceArgs.push(attrs ?? {});
      traceOpts.push(opts);
      calls.push(`trace:${String(attrs?.input)}`);
      return makeTrace(name, attrs);
    },
    forceFlush: () => {
      calls.push("flush");
    },
  };
  return { client, calls, traceArgs, traceOpts, genArgs, updateArgs, traceIO, traceAttrs };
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

test("subscriber mapeia os campos rec.* nos payloads de trace/generation/update", () => {
  const { client, traceArgs, genArgs, updateArgs } = fakeClient();
  const sub = new LangfuseExporter(client, "hx", { logPayloads: true }).subscriber;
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
  expect(genArgs[0]?.model).toBe("m");
  expect(genArgs[0]?.input).toEqual([{ role: "user", content: "faça X" }]);
  // Saída no formato de chat: o dashboard mostra a resposta como mensagem.
  expect(genArgs[0]?.output).toEqual([{ role: "assistant", content: "feito" }]);
  expect(genArgs[0]?.usageDetails).toEqual({ input: 100, output: 20 });
  expect(genArgs[0]?.metadata).toEqual({ usdEstimado: 0.001 });

  expect(updateArgs).toHaveLength(1);
  expect(updateArgs[0]?.output).toBe("completed");
  expect(updateArgs[0]?.metadata).toEqual({ usd: 0.001 });
});

test("Q54.3: generation leva duração, modelo pedido e cache no metadata; usage intacto", () => {
  const { client, genArgs } = fakeClient();
  const sub = new LangfuseExporter(client).subscriber;
  sub({ kind: "run_start", runId: "r1", task: "faça X" });
  sub({
    kind: "llm_call",
    runId: "r1",
    agent: "main",
    iteration: 1,
    model: "servido",
    requestedModel: "pedido",
    durationMs: 1500,
    inTokens: 100,
    outTokens: 20,
    cachedTokens: 80,
    cacheCreationTokens: 10,
    usd: 0.001,
  });
  expect(genArgs[0]?.model).toBe("servido");
  expect(genArgs[0]?.usageDetails).toEqual({ input: 100, output: 20 });
  expect(genArgs[0]?.metadata).toEqual({
    usdEstimado: 0.001,
    requestedModel: "pedido",
    durationMs: 1500,
    cachedTokens: 80,
    cacheCreationTokens: 10,
  });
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

test("trace raiz usa o mesmo id que o hx manda ao shim (X-Langfuse-Trace-Id)", async () => {
  // createTraceId(seed) do SDK é sha256(seed)[0:32] — o id tem de bater para o
  // Langfuse juntar a generation do shim e a do hx no mesmo trace.
  const seed = new TextEncoder().encode("r1");
  const hex = Buffer.from(await crypto.subtle.digest("SHA-256", seed)).toString("hex");
  const { client, traceOpts } = fakeClient();
  new LangfuseExporter(client).subscriber({ kind: "run_start", runId: "r1", task: "X" });

  expect(traceOpts[0]?.parentSpanContext?.traceId).toBe(langfuseTraceId("r1"));
  expect(langfuseTraceId("r1")).toBe(hex.slice(0, 32));
  expect(traceOpts[0]?.parentSpanContext?.spanId).toMatch(/^[0-9a-f]{16}$/);
});

test("trace recebe nome, input e output (raiz tem pai sintético, então não herda)", () => {
  // Validado contra Langfuse 4.36: sem isso o trace chega com name/input/output vazios.
  const { client, traceIO, traceAttrs } = fakeClient();
  const sub = new LangfuseExporter(client).subscriber;
  sub({ kind: "run_start", runId: "r1", task: "faça X" });
  sub({ kind: "run_end", runId: "r1", outcome: "completed", spend: {} });
  expect(traceAttrs).toEqual(["langfuse.trace.name=hx"]);
  expect(traceIO).toEqual([{ input: "faça X" }, { output: "completed" }]);
});

test("evento não mapeado é ignorado", () => {
  const { client, calls } = fakeClient();
  const sub = new LangfuseExporter(client).subscriber;
  sub({ kind: "tool_call", tool: "grep" });
  expect(calls).toEqual([]);
});

test("llm_error cria generation com contexto e ignora emissão duplicada", () => {
  const { client, genArgs } = fakeClient();
  const sub = new LangfuseExporter(client, "hx", { logPayloads: true }).subscriber;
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
      model: "m",
      input: [{ role: "user", content: "faça X" }],
      output: { error: "rate limit" },
      usageDetails: { input: 0, output: 0 },
      metadata: { error: true, usdEstimado: 0 },
      level: "ERROR",
      statusMessage: "rate limit",
    },
  ]);
});

test("llm_call com tool calls vira mensagem assistant com tool_calls", () => {
  const { client, genArgs } = fakeClient();
  const sub = new LangfuseExporter(client, "hx", { logPayloads: true }).subscriber;
  sub({ kind: "run_start", runId: "r1", task: "X" });
  sub({
    kind: "llm_call",
    runId: "r1",
    agent: "main",
    iteration: 1,
    model: "m",
    output: null,
    toolCallDetails: [{ id: "c1", name: "grep", arguments: '{"q":"x"}' }],
  });
  expect(genArgs[0]?.output).toEqual([
    {
      role: "assistant",
      content: null,
      tool_calls: [
        { id: "c1", type: "function", function: { name: "grep", arguments: '{"q":"x"}' } },
      ],
    },
  ]);
});

// NET.4: cada acesso à internet vira um span sob o run (URL/consulta, status, bytes, ms).
test("NET.4: web_access vira observação sob o trace do run", () => {
  const { client, calls, genArgs } = fakeClient();
  const exp = new LangfuseExporter(client, "hx");
  exp.subscriber({ kind: "run_start", runId: "r1", task: "t" });
  exp.subscriber({
    kind: "web_access",
    runId: "r1",
    tool: "web_fetch",
    url: "https://example.org/",
    status: 200,
    bytes: 10,
    ms: 5,
    outcome: "ok",
  });
  exp.subscriber({
    kind: "web_access",
    runId: "r1",
    tool: "web_search",
    query: "q",
    status: null,
    bytes: 0,
    ms: 1,
    outcome: "blocked",
    reason: "x",
  });
  expect(calls).toContain("gen:web_fetch:undefined");
  expect(calls).toContain("gen:web_search:undefined");
  expect(genArgs.at(-2)).toMatchObject({
    input: { url: "https://example.org/" },
    output: { status: 200, bytes: 10, ms: 5, outcome: "ok" },
  });
  expect(genArgs.at(-1)).toMatchObject({ input: { query: "q" }, level: "WARNING" });
});
