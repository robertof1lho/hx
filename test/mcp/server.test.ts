import { expect, test } from "bun:test";
import type { Config } from "../../src/config.ts";
import type { EventSubscriber } from "../../src/kernel/events.ts";
import { McpServer } from "../../src/mcp/server.ts";
import type { WorkflowSummary } from "../../src/workflows/types.ts";

const registry = {
  names: () => ["alpha", "beta"],
  get(name: string) {
    if (name === "alpha")
      return {
        describe: "Executa alpha",
        input: { type: "object", properties: { task: { type: "string" } } },
      };
    if (name === "beta") return { describe: "Executa beta", input: { type: "object" } };
    throw new Error("não encontrado");
  },
};

function cfg(overrides: Partial<Config["mcp"]> = {}): Config {
  return {
    mcp: { maxSessionUsd: 0, maxSessionTokens: 0, maxWorkflowCalls: 0, ...overrides },
  } as Config;
}

function summary(runId: string): WorkflowSummary {
  return {
    runId,
    workflow: "alpha",
    outcome: "completed",
    phases: ["START"],
    spend: { usd: 0.25, tokens: 12 },
    runDir: `/runs/${runId}`,
    artifacts: { report: "ok" },
  };
}

function responseText(response: Record<string, unknown>): Record<string, unknown> {
  const result = response.result as { content: { text: string }[] };
  return JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
}

test("initialize e tools/list seguem JSON-RPC e expõem o schema do workflow", async () => {
  const server = new McpServer(cfg(), registry);
  const initialized = await server.handle(
    { jsonrpc: "2.0", id: 1, method: "initialize" },
    () => {},
  );
  expect(initialized).toEqual({
    jsonrpc: "2.0",
    id: 1,
    result: {
      protocolVersion: "2025-03-26",
      capabilities: { tools: {} },
      serverInfo: { name: "hx", version: "0.1.0" },
    },
  });
  const listed = await server.handle({ jsonrpc: "2.0", id: 2, method: "tools/list" }, () => {});
  expect(listed).toMatchObject({
    jsonrpc: "2.0",
    id: 2,
    result: {
      tools: [
        {
          name: "hx__alpha",
          description: "Executa alpha",
          inputSchema: registry.get("alpha").input,
        },
        { name: "hx__beta", description: "Executa beta", inputSchema: registry.get("beta").input },
      ],
    },
  });
});

test("tools/call retorna o resumo do workflow e cria orchestrator por chamada", async () => {
  let created = 0;
  const server = new McpServer(cfg(), registry, async () => {
    created += 1;
    const runId = `run-${created}`;
    return {
      runId,
      runDir: `/runs/${runId}`,
      spend: { toJSON: () => ({ usd: 0.25, tokens: 12 }) },
      runWorkflow: async () => summary(runId),
    };
  });
  const request = (id: number) =>
    server.handle(
      {
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name: "hx__alpha", arguments: { task: "x" } },
      },
      () => {},
    );
  const first = await request(1);
  const second = await request(2);
  expect(responseText(first as Record<string, unknown>)).toMatchObject({
    outcome: "completed",
    phases: ["START"],
    runDir: "/runs/run-1",
    artifacts: { report: "ok" },
  });
  expect(responseText(second as Record<string, unknown>)).toMatchObject({ runDir: "/runs/run-2" });
  expect(created).toBe(2);
});

test("limite de chamadas devolve erro de tool antes de criar outro orchestrator", async () => {
  let created = 0;
  const server = new McpServer(cfg({ maxWorkflowCalls: 1 }), registry, async () => {
    created += 1;
    return {
      runId: "only",
      runDir: "/runs/only",
      spend: { toJSON: () => ({ usd: 0, tokens: 0 }) },
      runWorkflow: async () => summary("only"),
    };
  });
  const call = () =>
    server.handle(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "hx__alpha", arguments: {} },
      },
      () => {},
    );
  await call();
  const denied = await call();
  const result = (denied as Record<string, unknown>).result as { isError: boolean };
  expect(result.isError).toBe(true);
  expect(responseText(denied as Record<string, unknown>).error).toContain("max_workflow_calls=1");
  expect(created).toBe(1);
});

test("progressToken recebe uma notificação por fase e é silencioso sem token", async () => {
  let subscriber: EventSubscriber | undefined;
  const server = new McpServer(cfg(), registry, async (sub) => {
    subscriber = sub;
    return {
      runId: "progress",
      runDir: "/runs/progress",
      spend: { toJSON: () => ({ usd: 0, tokens: 0 }) },
      runWorkflow: async () => {
        subscriber?.({ kind: "phase_done", phase: "FIRST" });
        subscriber?.({ kind: "phase_done", phase: "SECOND" });
        return summary("progress");
      },
    };
  });
  const messages: Record<string, unknown>[] = [];
  await server.handle(
    {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "hx__alpha", arguments: {}, _meta: { progressToken: "p-1" } },
    },
    (message) => messages.push(message),
  );
  expect(messages).toHaveLength(2);
  expect(messages.map((m) => (m.params as { progress: number }).progress)).toEqual([1, 2]);
  expect(messages.every((m) => m.method === "notifications/progress")).toBe(true);

  const silent: Record<string, unknown>[] = [];
  await server.handle(
    {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "hx__alpha", arguments: {} },
    },
    (message) => silent.push(message),
  );
  expect(silent).toEqual([]);
});
