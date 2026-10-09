// ADR-0039 (emenda 2026-10-09): pausa cooperativa do laço do agente (run em processo hospedeiro).
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Spend, defaultBudget } from "../../src/kernel/budget.ts";
import { EventLog } from "../../src/kernel/events.ts";
import type { LLMReply, Message } from "../../src/kernel/llm.ts";
import { AgentLoop } from "../../src/kernel/loop.ts";
import { PauseGate } from "../../src/kernel/pause-gate.ts";
import {
  emptyPause,
  pauseClock,
  readPause,
  requestInterrupt,
  writePause,
} from "../../src/kernel/pause.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";

const reply = (o: Partial<LLMReply>): LLMReply => ({
  content: null,
  toolCalls: [],
  raw: null,
  usage: { inputTokens: 10, outputTokens: 2, costUsd: 0 },
  provider: null,
  ...o,
});
const profile = {
  name: "t",
  description: "d",
  model: null,
  tools: [],
  systemPrompt: "s",
  maxIterations: 5,
  runtime: "model",
  eagerSkills: [],
};
class FakeLLM {
  calls = 0;
  constructor(private script: LLMReply[]) {}
  async complete(_m: Message[]) {
    this.calls += 1;
    return this.script.shift() as LLMReply;
  }
}

function rig(script: LLMReply[]) {
  const dir = mkdtempSync(join(tmpdir(), "hx-gate-"));
  const log = new EventLog(dir, { echo: false });
  const spend = new Spend();
  spend.setPauseClock(pauseClock(dir));
  const llm = new FakeLLM(script);
  const ac = new AbortController();
  const gate = new PauseGate({
    runDir: dir,
    log,
    onInterrupt: () => ac.abort(),
    aborted: () => ac.signal.aborted,
    pollMs: 10,
  });
  spend.setGate(gate);
  const loop = new AgentLoop(llm, log, spend, defaultBudget(), { cancel: ac.signal });
  const kinds = () =>
    readFileSync(join(dir, "events.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>);
  return { dir, log, spend, llm, loop, kinds, ac };
}

const requestPause = (dir: string, since = Date.now()) =>
  writePause(dir, { ...emptyPause(), paused: true, since, method: "cooperative" });
const release = (dir: string) => {
  const p = readPause(dir);
  writePause(dir, {
    ...p,
    paused: false,
    since: null,
    intervals: [...p.intervals, { from: p.since ?? 0, to: Date.now() }],
  });
};

test("C2/C3: pausado antes da iteração, o laço não chama o modelo, avisa com run_pause_ack e segue ao continuar", async () => {
  const r = rig([reply({ content: "pronto" })]);
  requestPause(r.dir);
  const run = r.loop.run(profile, new ToolRegistry(), "faça");
  await Bun.sleep(300);
  expect(r.llm.calls).toBe(0);
  const ack = r.kinds().find((e) => e.kind === "run_pause_ack");
  expect(ack).toBeDefined();
  expect(r.kinds().some((e) => e.kind === "run_paused" && e.method === "cooperative")).toBe(true);
  // sem ack repetido enquanto espera
  await Bun.sleep(100);
  expect(r.kinds().filter((e) => e.kind === "run_pause_ack")).toHaveLength(1);

  release(r.dir);
  const res = await run;
  expect(res.ok).toBe(true);
  expect(r.llm.calls).toBe(1);
  expect(r.kinds().map((e) => e.kind)).toContain("run_continued");
});

test("C2: a pausa pedida durante uma ferramenta vale na fronteira seguinte (entre ferramentas e antes da próxima chamada)", async () => {
  const dir0 = { v: "" };
  const r = rig([
    reply({
      toolCalls: [
        { id: "1", name: "pede_pausa", arguments: "{}" },
        { id: "2", name: "segunda", arguments: "{}" },
      ],
    }),
    reply({ content: "fim" }),
  ]);
  dir0.v = r.dir;
  const ran: string[] = [];
  const tools = new ToolRegistry();
  tools.add({
    name: "pede_pausa",
    description: "x",
    parameters: { type: "object", properties: {} },
    fn: () => {
      ran.push("pede_pausa");
      requestPause(dir0.v); // o `hx pause` chega com a ferramenta em voo: ela termina
      return "ok";
    },
  });
  tools.add({
    name: "segunda",
    description: "x",
    parameters: { type: "object", properties: {} },
    fn: () => {
      ran.push("segunda");
      return "ok";
    },
  });
  const p = { ...profile, tools: ["pede_pausa", "segunda"] };
  const run = r.loop.run(p, tools, "faça");
  await Bun.sleep(300);
  expect(ran).toEqual(["pede_pausa"]); // a segunda ferramenta espera
  expect(r.llm.calls).toBe(1);
  release(r.dir);
  const res = await run;
  expect(res.ok).toBe(true);
  expect(ran).toEqual(["pede_pausa", "segunda"]);
  expect(r.llm.calls).toBe(2);
});

test("C2: o tempo pausado não conta no limite de parede", async () => {
  const r = rig([reply({ content: "pronto" })]);
  const spend = new Spend();
  spend.setPauseClock(pauseClock(r.dir));
  requestPause(r.dir);
  const t0 = Date.now();
  const run = r.loop.run(profile, new ToolRegistry(), "faça");
  await Bun.sleep(500);
  release(r.dir);
  await run;
  const wall = (Date.now() - t0) / 1000;
  expect(spend.pausedMs()).toBeGreaterThan(450);
  expect(spend.elapsedSeconds).toBeLessThan(wall - 0.45);
  // o limite de 0,3 s não estoura por causa dos ~0,5 s pausados
  expect(() => spend.check({ ...defaultBudget(), maxWallSeconds: 0.3 })).not.toThrow();
});

test("C4: interrupt.json encerra um laço pausado sem chamar o modelo", async () => {
  const r = rig([reply({ content: "nunca" })]);
  requestPause(r.dir);
  const run = r.loop.run(profile, new ToolRegistry(), "faça");
  await Bun.sleep(150);
  requestInterrupt(r.dir, "teste");
  const res = await run;
  expect(res.reason).toBe("interrupted");
  expect(r.llm.calls).toBe(0);
});

test("pausa de outro método (freezer/signals) não bloqueia o laço", async () => {
  const r = rig([reply({ content: "pronto" })]);
  writePause(r.dir, { ...emptyPause(), paused: true, since: Date.now(), method: "signals" });
  const res = await r.loop.run(profile, new ToolRegistry(), "faça");
  expect(res.ok).toBe(true);
});
