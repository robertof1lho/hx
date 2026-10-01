// Sessão interativa (openSession) no LangfuseExporter — débito #5.
import { expect, test } from "bun:test";
import { langfuseTraceId } from "../../src/kernel/llm.ts";
import {
  type LangfuseClient,
  LangfuseExporter,
  type LangfuseGenerationAttributes,
  type LangfuseObservation,
  type LangfuseRootOptions,
} from "../../src/observability/langfuse.ts";

function sessionFake() {
  const log: string[] = [];
  const opts: (LangfuseRootOptions | undefined)[] = [];
  const traceIO: { input?: unknown; output?: unknown }[] = [];
  const spanAttrs: { name: string; attrs?: LangfuseGenerationAttributes }[] = [];
  function obs(path: string): LangfuseObservation {
    return {
      startObservation: (name, attrs, o) => {
        const kind = o?.asType === "generation" ? "gen" : "span";
        log.push(`${kind}:${path}/${name}`);
        spanAttrs.push({ name, attrs });
        return obs(`${path}/${name}`);
      },
      update: (a) => log.push(`update:${path}:${JSON.stringify(a.output)}`),
      setTraceIO: (io) => traceIO.push(io),
      otelSpan: { setAttribute: () => {} },
      end: () => log.push(`end:${path}`),
    };
  }
  const client: LangfuseClient = {
    startObservation: (name, attrs, o) => {
      opts.push(o);
      const sid = String((attrs?.metadata as { sessionId?: string } | undefined)?.sessionId);
      log.push(`trace:${name}:${sid}`);
      return obs(sid);
    },
    forceFlush: () => {
      log.push("flush");
    },
  };
  return { client, log, opts, traceIO, spanAttrs };
}

test("S1: session_open abre trace com traceId derivado do runId", () => {
  const { client, log, opts } = sessionFake();
  const sub = new LangfuseExporter(client).subscriber;
  sub({ kind: "session_open", runId: "r1", sessionId: "r1", manager: "manager" });
  expect(log).toEqual(["trace:hx-session:r1"]);
  expect(opts[0]?.parentSpanContext?.traceId).toBe(langfuseTraceId("r1"));
});

test("S2: cada turno da sessão vira span filho com input/output", () => {
  const { client, log, spanAttrs } = sessionFake();
  const sub = new LangfuseExporter(client).subscriber;
  sub({ kind: "session_open", runId: "r1", sessionId: "r1" });
  sub({ kind: "session_turn_start", runId: "r1", sessionId: "r1", turn: 1, input: "oi" });
  sub({
    kind: "session_turn_end",
    runId: "r1",
    sessionId: "r1",
    turn: 1,
    outcome: "settled",
    output: "olá",
  });
  expect(log).toEqual([
    "trace:hx-session:r1",
    "span:r1/session_turn#1",
    'update:r1/session_turn#1:{"outcome":"settled","text":"olá"}',
    "end:r1/session_turn#1",
  ]);
  expect(spanAttrs[0]?.attrs?.input).toBe("oi");
});

test("S3: llm_call durante a sessão vira generation sob o turno da trace da sessão", () => {
  const { client, log } = sessionFake();
  const sub = new LangfuseExporter(client).subscriber;
  sub({ kind: "session_open", runId: "r1", sessionId: "r1" });
  sub({ kind: "llm_call", runId: "r1", agent: "manager", iteration: 0, model: "m" });
  sub({ kind: "session_turn_start", runId: "r1", sessionId: "r1", turn: 1, input: "oi" });
  sub({ kind: "llm_call", runId: "r1", agent: "manager", iteration: 1, model: "m" });
  sub({ kind: "llm_error", runId: "r1", agent: "manager", iteration: 2, message: "x" });
  expect(log).toEqual([
    "trace:hx-session:r1",
    "gen:r1/manager#0",
    "end:r1/manager#0",
    "span:r1/session_turn#1",
    "gen:r1/session_turn#1/manager#1",
    "end:r1/session_turn#1/manager#1",
    "gen:r1/session_turn#1/manager#2",
    "end:r1/session_turn#1/manager#2",
  ]);
});

test("S4: session_close encerra a trace e faz flush; duas sessões não se misturam", () => {
  const { client, log, opts, traceIO } = sessionFake();
  const sub = new LangfuseExporter(client).subscriber;
  sub({ kind: "session_open", runId: "r1", sessionId: "r1" });
  sub({ kind: "session_turn_start", runId: "r1", sessionId: "r1", turn: 1, input: "a" });
  sub({ kind: "session_close", runId: "r1", sessionId: "r1", turns: 1 });
  sub({ kind: "session_open", runId: "r1", sessionId: "r1#2" });
  sub({ kind: "llm_call", runId: "r1", agent: "manager", iteration: 1, model: "m" });
  sub({ kind: "session_close", runId: "r1", sessionId: "r1#2", turns: 0 });
  sub({ kind: "llm_call", runId: "r1", agent: "manager", iteration: 9, model: "m" });
  expect(log).toEqual([
    "trace:hx-session:r1",
    "span:r1/session_turn#1",
    'update:r1/session_turn#1:{"outcome":"closed"}',
    "end:r1/session_turn#1",
    'update:r1:{"turns":1}',
    "end:r1",
    "flush",
    "trace:hx-session:r1#2",
    "gen:r1#2/manager#1",
    "end:r1#2/manager#1",
    'update:r1#2:{"turns":0}',
    "end:r1#2",
    "flush",
  ]);
  expect(opts[0]?.parentSpanContext?.traceId).not.toBe(opts[1]?.parentSpanContext?.traceId);
  expect(traceIO.some((io) => io.output !== undefined)).toBe(true);
});
