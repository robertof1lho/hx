import { expect, test } from "bun:test";
import type { MemoryClient, MemoryObservation } from "../../src/memory/client.ts";
import { MemoryExporter } from "../../src/memory/exporter.ts";

class FakeClient implements MemoryClient {
  readonly observations: MemoryObservation[] = [];
  async observe(observation: MemoryObservation): Promise<void> {
    this.observations.push(observation);
  }
  async search() {
    return [];
  }
  async handoffCreate() {
    return { id: "h1" };
  }
  async handoffClaim() {
    return null;
  }
}

test("exportador publica apenas kinds permitidos (paridade D11)", async () => {
  const client = new FakeClient();
  const exporter = new MemoryExporter(client, {
    project: "hx",
    captureToolIo: false,
    excludeKinds: [],
  });
  const allowed = [
    "workflow_start",
    "workflow_end",
    "phase_done",
    "run_start",
    "run_end",
    "agentic_run_start",
    "agentic_run_end",
    "validation",
    "review",
    "review_inconclusive",
    "review_sem_veredito",
    "escalate_model",
    "correction_loop",
    "budget_stop",
    "budget_warning",
    "agent_max_iterations",
    "subscription_quota_stop",
    "interrupted",
    "llm_error",
    "commit_attempt",
    "commit_done",
    "tool_call",
  ];
  const rejected = [
    // kinds reais emitidos pelo runtime mas fora da allowlist (telemetria interna/verbosa):
    "agent_start",
    "agent_done",
    "llm_call",
    "context_compacted",
    "tool_call_blocked",
    "eager_skill_missing",
    "session_open",
    "claude_agent_start",
    "claude_agent_done",
    "claude_agent_bad_output",
    "steering_injected",
    "usage_estimated",
    "compaction",
    "compaction_skipped",
    "spawn_team",
    "delegate",
    "interactive_session_state",
    "interactive_session_error",
    "interactive_session_start",
    "unknown",
  ];
  for (const kind of [...allowed, ...rejected]) {
    exporter.subscriber({ kind, runId: "r1" });
  }
  await Promise.resolve();
  expect(client.observations.map((e) => e.kind)).toEqual(allowed);
});

test("tool_call nunca exporta I/O sem opt-in", async () => {
  const client = new FakeClient();
  const exporter = new MemoryExporter(client, {
    project: "hx",
    captureToolIo: false,
    excludeKinds: [],
  });
  exporter.subscriber({
    kind: "tool_call",
    runId: "r1",
    agent: "manager",
    tool: "read_file",
    args: '{"token":"SECRET"}',
    result: "SECRET_RESULT",
  });
  await Promise.resolve();
  expect(client.observations[0]).toEqual({
    project: "hx",
    session: "r1",
    kind: "tool_call",
    fields: { tool: "read_file", ok: true },
  });
});

test("tool_call detecta falha a partir do resultado (ERRO/BLOQUEADO)", async () => {
  const client = new FakeClient();
  const exporter = new MemoryExporter(client, {
    project: "hx",
    captureToolIo: false,
    excludeKinds: [],
  });
  exporter.subscriber({
    kind: "tool_call",
    runId: "r1",
    tool: "write_file",
    args: "{}",
    result: "ERRO ao executar 'write_file': Error: falhou",
  });
  exporter.subscriber({
    kind: "tool_call",
    runId: "r1",
    tool: "shell",
    args: "{}",
    result: "BLOQUEADO por hook: negado",
  });
  await Promise.resolve();
  expect(client.observations.map((o) => o.fields)).toEqual([
    { tool: "write_file", ok: false },
    { tool: "shell", ok: false },
  ]);
});

test("opt-in inclui I/O e exclude_kinds vence a allowlist", async () => {
  const client = new FakeClient();
  const exporter = new MemoryExporter(client, {
    project: "hx",
    captureToolIo: true,
    excludeKinds: ["workflow_start"],
  });
  exporter.subscriber({ kind: "workflow_start", runId: "r1" });
  exporter.subscriber({
    kind: "tool_call",
    runId: "r1",
    tool: "x",
    args: { a: 1 },
    result: { b: 2 },
  });
  await Promise.resolve();
  expect(client.observations).toEqual([
    {
      project: "hx",
      session: "r1",
      kind: "tool_call",
      fields: { tool: "x", ok: true, args: { a: 1 }, result: { b: 2 } },
    },
  ]);
});

test("rejeição do cliente é contida pelo EventLog", async () => {
  const client = new FakeClient();
  client.observe = async () => Promise.reject(new Error("fora"));
  const exporter = new MemoryExporter(client, {
    project: "hx",
    captureToolIo: false,
    excludeKinds: [],
  });
  expect(() => exporter.subscriber({ kind: "workflow_start", runId: "r1" })).not.toThrow();
});
