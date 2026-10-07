// SPEC-0015 H1/H2 (D9): hooks declarativos `[[hooks]]` — shell (JSON no stdin, pelas operações do
// run) ou url (POST JSON); falha e timeout viram `hook_failed`; cada evento novo dispara da sua
// fonte no EventLog.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseDeclarativeHooks } from "../../src/config/index.ts";
import {
  type DeclarativeHook,
  HOOK_EVENTS,
  attachDeclarativeHooks,
  hookEventOf,
} from "../../src/hooks/declarative.ts";
import { Spend } from "../../src/kernel/budget.ts";
import { DEFAULT_COMPACTION, compact } from "../../src/kernel/compaction.ts";
import { EventLog } from "../../src/kernel/events.ts";
import type { LLMReply, Message } from "../../src/kernel/llm.ts";
import { LocalOperations } from "../../src/operations/local.ts";
import { fakeOps } from "../fake-ops.ts";

const tmp = (): string => mkdtempSync(join(tmpdir(), "hx-dhooks-"));
const newLog = (): EventLog => new EventLog(join(tmp(), "run-1"), { echo: false });
const kinds = (log: EventLog): Record<string, unknown>[] =>
  readFileSync(log.path, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as Record<string, unknown>);
const hook = (h: Partial<DeclarativeHook>): DeclarativeHook => ({
  event: "run_end",
  timeoutS: 10,
  ...h,
});

const servers: { stop(force?: boolean): void }[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.stop(true);
});

test("H1 — hook de shell recebe o JSON do evento no stdin, pelas operações do run", async () => {
  const dir = tmp();
  const log = newLog();
  const h = attachDeclarativeHooks(log, [hook({ command: "cat > got.json" })], {
    operations: () => new LocalOperations(dir),
  });
  log.emit("run_end", { outcome: "done", note: "aspas ' e $HOME" });
  await h?.waitForPending();
  const got = JSON.parse(readFileSync(join(dir, "got.json"), "utf8")) as Record<string, unknown>;
  expect(got).toMatchObject({
    hook_event: "run_end",
    kind: "run_end",
    outcome: "done",
    note: "aspas ' e $HOME",
  });
  expect(kinds(log).some((r) => r.kind === "hook_failed")).toBe(false);
});

test("H1 — shell que falha ou estoura o tempo emite hook_failed e não lança", async () => {
  const dir = tmp();
  const log = newLog();
  const h = attachDeclarativeHooks(
    log,
    [hook({ command: "echo ruim >&2; exit 3" }), hook({ command: "sleep 5", timeoutS: 0.3 })],
    { operations: () => new LocalOperations(dir) },
  );
  log.emit("run_end", { outcome: "done" });
  await h?.waitForPending();
  const failed = kinds(log).filter((r) => r.kind === "hook_failed");
  expect(failed).toHaveLength(2);
  expect(failed).toContainEqual(
    expect.objectContaining({ reason: "exit 3", detail: "ruim", hookEvent: "run_end" }),
  );
  expect(failed).toContainEqual(
    expect.objectContaining({ reason: "timeout", target: "command", sourceKind: "run_end" }),
  );
});

test("H1 — operações indisponíveis (ex.: sem jail) viram hook_failed", async () => {
  const log = newLog();
  const h = attachDeclarativeHooks(log, [hook({ command: "true" })], {
    operations: () => {
      throw new Error("ai-jail ausente");
    },
  });
  log.emit("run_end", {});
  await h?.waitForPending();
  expect(kinds(log)).toContainEqual(
    expect.objectContaining({ kind: "hook_failed", reason: "error", detail: "ai-jail ausente" }),
  );
});

test("H1 — hook de url recebe POST com o JSON; 500 e timeout viram hook_failed", async () => {
  const bodies: unknown[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const path = new URL(req.url).pathname;
      if (path === "/ok") {
        bodies.push({
          method: req.method,
          type: req.headers.get("content-type"),
          json: await req.json(),
        });
        return new Response("ok");
      }
      if (path === "/lento") await Bun.sleep(2_000);
      return new Response("quebrou", { status: 500 });
    },
  });
  servers.push(server);
  const base = `http://127.0.0.1:${server.port}`;
  const log = newLog();
  const h = attachDeclarativeHooks(
    log,
    [
      hook({ url: `${base}/ok` }),
      hook({ url: `${base}/erro` }),
      hook({ url: `${base}/lento`, timeoutS: 0.3 }),
    ],
    { operations: () => fakeOps() },
  );
  log.emit("agentic_run_end", { outcome: "done" });
  await h?.waitForPending();
  expect(bodies).toEqual([
    {
      method: "POST",
      type: "application/json",
      json: expect.objectContaining({
        hook_event: "run_end",
        kind: "agentic_run_end",
        outcome: "done",
      }),
    },
  ]);
  const failed = kinds(log).filter((r) => r.kind === "hook_failed");
  expect(failed).toContainEqual(
    expect.objectContaining({ reason: "http 500", target: "url", detail: "quebrou" }),
  );
  expect(failed).toContainEqual(expect.objectContaining({ reason: "timeout", target: "url" }));
});

test("H1 — o hook roda em segundo plano: o emit não espera o comando", async () => {
  const log = newLog();
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const ops = {
    ...fakeOps(),
    run: async () => {
      await gate;
      return { exitCode: 0, stdout: "", stderr: "", timedOut: false };
    },
  };
  const h = attachDeclarativeHooks(log, [hook({ command: "x" })], { operations: () => ops });
  log.emit("run_end", {});
  let done = false;
  void h?.waitForPending().then(() => {
    done = true;
  });
  await Bun.sleep(10);
  expect(done).toBe(false);
  release();
  await h?.waitForPending();
  expect(done).toBe(true);
});

test("H2 — cada evento novo dispara da sua fonte no EventLog", async () => {
  const sources: [string, string][] = [
    ["session_open", "session_start"],
    ["interactive_session_start", "session_start"],
    ["session_close", "session_end"],
    ["pre_compact", "pre_compact"],
    ["context_compacted", "post_compact"],
    ["child_start", "subagent_start"],
    ["delegate", "subagent_start"],
    ["child_done", "subagent_stop"],
    ["delegate_done", "subagent_stop"],
    ["run_end", "run_end"],
    ["agentic_run_end", "run_end"],
  ];
  for (const [kind, event] of sources) expect(hookEventOf(kind)).toBe(event as never);
  expect(hookEventOf("tool_call")).toBeUndefined();
  expect(hookEventOf("toString")).toBeUndefined();

  const log = newLog();
  const ops = fakeOps();
  const h = attachDeclarativeHooks(
    log,
    HOOK_EVENTS.map((event) => hook({ event, command: `on-${event}` })),
    { operations: () => ops },
  );
  for (const [kind] of sources) log.emit(kind, {});
  log.emit("tool_call", {}); // fora do mapa: não dispara nada
  await h?.waitForPending();
  const fired = ops.cmds.map((c) => /on-([a-z_]+)/.exec(c)?.[1]);
  expect(fired).toEqual(sources.map(([, event]) => event));
  for (const [i, [kind]] of sources.entries()) expect(ops.cmds[i]).toContain(`"kind":"${kind}"`);
});

test("H2 — compact() emite pre_compact antes de compactar (fonte do hook)", async () => {
  const log = newLog();
  const ops = fakeOps();
  const h = attachDeclarativeHooks(log, [hook({ event: "pre_compact", command: "pre" })], {
    operations: () => ops,
  });
  const messages: Message[] = [
    { role: "system", content: "s" },
    { role: "user", content: "t" },
  ];
  for (let i = 0; i < 6; i++) {
    messages.push({ role: "assistant", content: `a${i}` }, { role: "user", content: `u${i}` });
  }
  const summarizer = {
    async complete(): Promise<LLMReply> {
      return {
        content: "resumo",
        toolCalls: [],
        raw: null,
        usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 },
        provider: null,
      };
    },
  };
  await compact(
    messages,
    summarizer,
    new Spend(),
    { ...DEFAULT_COMPACTION, keepLastTurns: 2 },
    log,
    null,
  );
  await h?.waitForPending();
  const seq = kinds(log).map((r) => r.kind);
  expect(seq.indexOf("pre_compact")).toBeGreaterThanOrEqual(0);
  expect(seq.indexOf("pre_compact")).toBeLessThan(seq.indexOf("compaction"));
  expect(ops.cmds).toHaveLength(1);
});

test("H1 — sem [[hooks]] não assina nada", () => {
  const log = newLog();
  expect(attachDeclarativeHooks(log, [], { operations: () => fakeOps() })).toBeNull();
  expect(log.subscribers).toHaveLength(0);
});

test("[[hooks]]: parsing com timeout padrão 10 e validação", () => {
  expect(parseDeclarativeHooks({ enabled: true })).toEqual([]);
  expect(
    parseDeclarativeHooks([
      { event: "run_end", command: "notify" },
      { event: "subagent_stop", url: "http://127.0.0.1:9/x", timeout_s: 2 },
    ]),
  ).toEqual([
    { event: "run_end", command: "notify", timeoutS: 10 },
    { event: "subagent_stop", url: "http://127.0.0.1:9/x", timeoutS: 2 },
  ]);
  expect(() => parseDeclarativeHooks([{ event: "nope", command: "x" }])).toThrow(/event inválido/);
  expect(() => parseDeclarativeHooks([{ event: "run_end" }])).toThrow(/exatamente um/);
  expect(() =>
    parseDeclarativeHooks([{ event: "run_end", command: "x", url: "http://a" }]),
  ).toThrow(/exatamente um/);
  expect(() => parseDeclarativeHooks([{ event: "run_end", command: "x", timeout_s: 0 }])).toThrow(
    /timeout_s/,
  );
});
