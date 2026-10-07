import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatInspection, inspectRun } from "../../src/observability/run-inspect.ts";
import { inspectTools } from "../../src/tools/inspect.ts";

function runWith(events: Record<string, unknown>[]): string {
  const dir = join(mkdtempSync(join(tmpdir(), "hx-ri-")), "20261006T120000-abc123");
  const lines = events.map((e, i) => JSON.stringify({ ts: 1000 + i, seq: i + 1, ...e }));
  require("node:fs").mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "events.jsonl"), `${lines.join("\n")}\n{"partial`);
  return dir;
}

const EVENTS: Record<string, unknown>[] = [
  { kind: "agent_start", agent: "manager" },
  { kind: "llm_call", agent: "manager", inTokens: 100, outTokens: 10, usd: 0.5 },
  {
    kind: "child_start",
    agent: "implementer",
    spanId: "s1",
    agentPath: "manager/implementer#0",
    task: "Objetivo: corrigir o parser",
  },
  { kind: "agent_start", agent: "implementer" },
  { kind: "llm_call", agent: "implementer", inTokens: 50, outTokens: 5, usd: 0.25 },
  {
    kind: "tool_call",
    agent: "implementer",
    tool: "read_file",
    args: '{"path":"src/a.ts"}',
    result: "ERROR: not found\nsecond line",
  },
  { kind: "tool_call", agent: "implementer", tool: "edit_file", result: "ok: edited" },
  { kind: "agent_max_iterations", agent: "implementer" },
  { kind: "child_done", agent: "implementer", spanId: "s1", ok: false, reason: "max_iterations" },
  { kind: "delegate", agent: "reader", task: "listar testes" },
  { kind: "tool_call", agent: "reader", tool: "run_command", result: "BLOCKED: not allowed" },
  { kind: "delegate_done", agent: "reader", ok: true },
];

test("run_inspect: agrega por agente, pareia filhos e lista falhas sem conteúdo do modelo", () => {
  const r = inspectRun(runWith(EVENTS), { now: 1020_000 });
  expect(r.runId).toBe("20261006T120000-abc123");
  expect(r.events).toBe(EVENTS.length);
  expect(r.totals).toEqual({ llmCalls: 2, inTokens: 150, outTokens: 15, usd: 0.75 });
  const impl = r.agents.find((a) => a.agent === "implementer");
  expect(impl).toMatchObject({
    llmCalls: 1,
    toolCalls: 2,
    failedToolCalls: 1,
    state: "max_iterations",
  });
  expect(r.agents.find((a) => a.agent === "manager")?.state).toBe("running");
  expect(r.children).toEqual([
    {
      via: "spawn_team",
      agent: "implementer",
      path: "manager/implementer#0",
      task: "Objetivo: corrigir o parser",
      state: "done",
      ok: false,
      reason: "max_iterations",
    },
    {
      via: "delegate",
      agent: "reader",
      path: "reader",
      task: "listar testes",
      state: "done",
      ok: true,
    },
  ]);
  expect(r.failures.map((f) => `${f.agent} ${f.tool} ${f.target} ${f.result}`)).toEqual([
    "implementer read_file src/a.ts ERROR: not found",
    "reader run_command  BLOCKED: not allowed",
  ]);
  expect(r.lastEventAgeS).toBe(9);
});

test("run_inspect: filtro por agente e corte dos eventos recentes", () => {
  const dir = runWith(EVENTS);
  const r = inspectRun(dir, { agent: "implementer", last: 2 });
  expect(r.recent.map((e) => e.kind)).toEqual(["agent_max_iterations", "child_done"]);
  expect(r.failures).toHaveLength(1);
  const text = formatInspection(r);
  expect(text).toContain("manager/implementer#0");
  expect(text).toContain("failed 1");
  expect(text).not.toContain("second line");
});

test("run_inspect: run sem eventos e tool do gerente", async () => {
  const empty = mkdtempSync(join(tmpdir(), "hx-ri-empty-"));
  expect(inspectRun(empty).events).toBe(0);
  const [tool] = inspectTools(runWith(EVENTS));
  expect(tool?.name).toBe("run_inspect");
  expect(tool?.mutates).toBe(false);
  const out = await tool!.fn({ agent: "reader" });
  expect(out).toContain("BLOCKED: not allowed");
  expect(out).not.toContain("ERROR: not found");
});
