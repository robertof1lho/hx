import { expect, test } from "bun:test";
import type { Config } from "../../src/config/index.ts";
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
  const listed = (await server.handle(
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
    () => {},
  )) as {
    jsonrpc: string;
    id: number;
    result: { tools: { name: string; description: string; inputSchema: unknown }[] };
  };
  expect(listed).toMatchObject({ jsonrpc: "2.0", id: 2 });
  // Q56: as ferramentas de controle vêm antes; as de workflow seguem, marcadas como síncronas.
  const wf = listed.result.tools.filter((t) => t.name.startsWith("hx__"));
  expect(wf.map((t) => [t.name, t.inputSchema])).toEqual([
    ["hx__alpha", registry.get("alpha").input],
    ["hx__beta", registry.get("beta").input],
  ]);
  expect(wf[0]?.description).toStartWith("Executa alpha");
  expect(wf[0]?.description).toContain("Prefer hx_start");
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

test("Q56.3: tools/list expõe as 6 ferramentas de controle com descrição em inglês e schema", async () => {
  const server = new McpServer(cfg(), registry);
  const listed = (await server.handle(
    { jsonrpc: "2.0", id: 9, method: "tools/list" },
    () => {},
  )) as {
    result: {
      tools: {
        name: string;
        description: string;
        inputSchema: { type: string; required?: string[] };
      }[];
    };
  };
  const byName = new Map(listed.result.tools.map((t) => [t.name, t]));
  for (const n of [
    "hx_start",
    "hx_status",
    "hx_report",
    "hx_runs",
    "hx_wait",
    "hx_interrupt",
    "hx_pause",
    "hx_continue",
    "hx_delete_run",
    "hx_forget_project",
  ]) {
    const t = byName.get(n);
    expect(t?.inputSchema.type).toBe("object");
    expect(t?.description).toMatch(/^[A-Z][a-z]/); // inglês, frase começando com verbo
  }
  expect(byName.get("hx_start")?.inputSchema.required).toEqual(["project_dir"]);
  expect(byName.get("hx_status")?.inputSchema.required).toEqual(["run_id", "project_dir"]);
  expect(byName.has("hx__alpha")).toBe(true);
});

test("Q56.3: hx_start → hx_wait → hx_report por JSON-RPC com o run destacado falso", async () => {
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { RunControl } = await import("../../src/mcp/control.ts");
  const dir = mkdtempSync(join(tmpdir(), "hx-mcp-rpc-"));
  Bun.spawnSync(["git", "init", "-q"], { cwd: dir });
  writeFileSync(join(dir, "a.txt"), "a");
  const fake = join(import.meta.dir, "..", "fixtures", "mcp", "fake-run.ts");
  const control = new RunControl({
    command: (s) => [process.execPath, fake, "--run-id", s.runId, s.task],
    env: { ...process.env, FAKE_RUN_MS: "300" } as Record<string, string>,
  });
  const server = new McpServer(cfg(), registry, undefined, control);
  const call = async (name: string, args: Record<string, unknown>) =>
    responseText(
      (await server.handle(
        { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
        () => {},
      )) as Record<string, unknown>,
    );

  const started = await call("hx_start", { project_dir: dir, task: "via mcp" });
  expect(started.ok).toBe(true);
  const ref = { run_id: started.runId, project_dir: dir };
  const waited = await call("hx_wait", { ...ref, timeout_s: 5 });
  expect(waited).toMatchObject({ state: "finished", outcome: "completed", task: "via mcp" });
  const report = await call("hx_report", ref);
  expect(report).toMatchObject({ finished: true, report: { outcome: "completed" } });
  const runs = (await call("hx_runs", { project_dir: dir })) as { runs: { runId: string }[] };
  expect(runs.runs.map((r) => r.runId)).toEqual([String(started.runId)]);
  const bad = await server.handle(
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "hx_status", arguments: {} } },
    () => {},
  );
  expect((bad as { result: { isError?: boolean } }).result.isError).toBe(true);
}, 15_000);
