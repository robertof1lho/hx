import { expect, test } from "bun:test";
// paridade: reference/tests/test_session.py (fiação do open_session)
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import { LLMClient, langfuseTraceId } from "../../src/kernel/llm.ts";
import { LangfuseExporter, type LangfuseObservation } from "../../src/observability/langfuse.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";
import { AgentSession, Channel } from "../../src/orchestrator/session.ts";

function projetoManager(): string {
  const d = mkdtempSync(join(tmpdir(), "hx-os-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  writeFileSync(
    join(d, ".ai", "agents", "manager.md"),
    "---\nname: manager\ndescription: gerente\ntools: read_file\n---\nvoce e o gerente\n",
  );
  writeFileSync(
    join(d, "config.toml"),
    '[operations]\nbackend = "local"\n[models]\nmain = "fake/m"\n',
  );
  return d;
}

test("openSession devolve AgentSession + Channel e emite session_open", async () => {
  const orch = await Orchestrator.create(await loadConfig(projetoManager()), { echo: false });
  const { session, channel } = orch.openSession();
  expect(session).toBeInstanceOf(AgentSession);
  expect(channel).toBeInstanceOf(Channel);
  const opened = channel
    .drain()
    .find((it) => it.kind === "event" && it.rec.kind === "session_open");
  expect(opened).toBeDefined();
});

test("openSession: eventos do EventLog chegam no Channel", async () => {
  const orch = await Orchestrator.create(await loadConfig(projetoManager()), { echo: false });
  const { channel } = orch.openSession();
  const seen: string[] = [];
  channel.subscribe((it) => {
    if (it.kind === "event") seen.push(String(it.rec.kind));
  });
  orch.log.emit("teste_evento", { x: 1 });
  expect(seen).toContain("teste_evento");
});

test("S4: send() emite turnos; unsubscribe emite session_close uma vez; sessões com ids distintos", async () => {
  const orch = await Orchestrator.create(await loadConfig(projetoManager()), { echo: false });
  orch.llm = {
    defaultModel: "fake/m",
    complete: async () => ({
      content: "pronto",
      toolCalls: [],
      raw: null,
      usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 },
      provider: null,
    }),
  };
  const seen: Record<string, unknown>[] = [];
  orch.log.subscribers.push((rec) => seen.push(rec));
  const first = orch.openSession();
  const res = await first.session.send("oi");
  expect(res.outcome).toBe("settled");
  first.unsubscribe();
  first.unsubscribe();
  const second = orch.openSession();
  second.unsubscribe();

  const ids = seen.filter((r) => r.kind === "session_open").map((r) => r.sessionId);
  expect(ids).toEqual([orch.runId, `${orch.runId}#2`]);
  const s1 = seen
    .filter((r) => r.sessionId === orch.runId)
    .map((r) => r.kind)
    .filter((k) => String(k).startsWith("session_"));
  expect(s1).toEqual(["session_open", "session_turn_start", "session_turn_end", "session_close"]);
  expect(seen.find((r) => r.kind === "session_turn_start")?.input).toBe("oi");
  expect(seen.find((r) => r.kind === "session_turn_end")?.output).toBe("pronto");
  expect(seen.filter((r) => r.kind === "session_close").length).toBe(2);
});

test("openSession sem manager.md → erro claro", async () => {
  const d = mkdtempSync(join(tmpdir(), "hx-os2-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  writeFileSync(join(d, "config.toml"), '[operations]\nbackend = "local"\n[models]\nmain = "m"\n');
  const orch = await Orchestrator.create(await loadConfig(d), { echo: false });
  expect(() => orch.openSession()).toThrow(/perfil 'manager' não encontrado/);
});

test("H2: na 2ª sessão o header de trace é langfuseTraceId(runId#2), igual ao traceId do exportador", async () => {
  const sent: (string | null)[] = [];
  const srv = Bun.serve({
    port: 0,
    fetch: (req) => {
      sent.push(req.headers.get("x-langfuse-trace-id"));
      return Response.json({ choices: [{ message: { content: "pronto" } }], usage: {} });
    },
  });
  const orch = await Orchestrator.create(await loadConfig(projetoManager()), { echo: false });
  orch.llm = new LLMClient({
    baseUrl: `http://localhost:${srv.port}`,
    apiKey: "k",
    defaultModel: "fake/m",
  });
  const exported: Record<string, string | undefined> = {};
  const noop: LangfuseObservation = {
    startObservation: () => noop,
    update: () => {},
    setTraceIO: () => {},
    otelSpan: { setAttribute: () => {} },
    end: () => {},
  };
  const exporter = new LangfuseExporter({
    startObservation: (_name, attrs, o) => {
      const sid = String((attrs?.metadata as { sessionId?: string } | undefined)?.sessionId);
      exported[sid] = o?.parentSpanContext?.traceId;
      return noop;
    },
    forceFlush: () => {},
  });
  orch.log.subscribers.push(exporter.subscriber);
  orch.openSession().unsubscribe();
  const second = orch.openSession();
  await second.session.send("oi");
  second.unsubscribe();
  srv.stop();
  const sid2 = `${orch.runId}#2`;
  expect(sent.length).toBeGreaterThan(0);
  expect(sent[0]).toBe(langfuseTraceId(sid2));
  expect(exported[sid2]).toBe(langfuseTraceId(sid2));
});
