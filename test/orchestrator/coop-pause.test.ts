// ADR-0039 (emenda 2026-10-09): run em processo hospedeiro (servidor MCP em processo, sessão
// interativa) = Orchestrator sem guard de recursos. Pausa, continuação e `hx runs rm` passam pelo
// canal cooperativo; nunca há sinal no pid, que é o do hospedeiro.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import type { LLMReply, Message } from "../../src/kernel/llm.ts";
import { readProcessInfo } from "../../src/kernel/pause.ts";
import {
  continueRun,
  deleteRun,
  pauseRun,
  runLiveness,
} from "../../src/observability/run-admin.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";

function projeto(): { dir: string; home: string } {
  const d = mkdtempSync(join(tmpdir(), "hx-coop-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  writeFileSync(
    join(d, ".ai", "agents", "manager.md"),
    "---\nname: manager\ndescription: gerente\ntools: read_file\n---\nvocê é o gerente\n",
  );
  writeFileSync(join(d, "README.md"), "x\n");
  writeFileSync(
    join(d, "config.toml"),
    '[operations]\nbackend = "local"\n[models]\nmain = "fake/m"\n',
  );
  return { dir: d, home: mkdtempSync(join(tmpdir(), "hx-coop-home-")) };
}

const reply = (o: Partial<LLMReply>): LLMReply => ({
  content: null,
  toolCalls: [],
  raw: null,
  usage: { inputTokens: 10, outputTokens: 2, costUsd: 0 },
  provider: null,
  ...o,
});
const read = (id: string): LLMReply =>
  reply({ toolCalls: [{ id, name: "read_file", arguments: '{"path":"README.md"}' }] });

class FakeLLM {
  defaultModel = "fake/m";
  calls = 0;
  /** Chamado dentro da chamada de modelo `n` (a pausa chega com ela em voo). */
  hook: ((n: number) => void) | null = null;
  constructor(private script: LLMReply[]) {}
  async complete(_m: Message[]) {
    this.calls += 1;
    this.hook?.(this.calls);
    return this.script.shift() as LLMReply;
  }
}

async function until(fn: () => boolean, ms = 5000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await Bun.sleep(20);
  }
  return fn();
}

const kinds = (runDir: string): string[] =>
  readFileSync(join(runDir, "events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => (JSON.parse(l) as { kind: string }).kind);

async function start(llm: FakeLLM, dir: string) {
  const orch = await Orchestrator.create(await loadConfig(dir), { echo: false });
  orch.llm = llm as never;
  orch.rebuildRegistry();
  return orch;
}

test("C1/C2/C3: pausar pelo hx pause: pausando até o ack, depois pausado; sem chamada de modelo; continua", async () => {
  const { dir, home } = projeto();
  const llm = new FakeLLM([read("a"), read("b"), reply({ content: "pronto" })]);
  const orch = await start(llm, dir);
  const deps = {
    home,
    kill: () => {
      throw new Error("nunca sinal no hospedeiro");
    },
  };
  // A pausa chega com a 1ª chamada de modelo em voo: ela termina, e o laço para na fronteira.
  let first: ReturnType<typeof pauseRun> | null = null;
  llm.hook = (n) => {
    if (n === 1) first = pauseRun(orch.runDir, deps);
  };
  const run = orch.runAgentic("faça X");

  expect(await until(() => kinds(orch.runDir).includes("run_pause_ack"))).toBe(true);
  expect(first).toMatchObject({ ok: true, method: "cooperative", state: "running" });
  expect(String((first as unknown as { message: string }).message)).toContain("pausando");

  const info = readProcessInfo(orch.runDir);
  expect(info).toMatchObject({ pid: process.pid, cooperative: true });

  const live = runLiveness(orch.runDir);
  expect(live).toMatchObject({ state: "paused", paused: true, pausing: false });
  const callsPausado = llm.calls;
  await Bun.sleep(300);
  expect(llm.calls).toBe(callsPausado); // sem chamada de modelo enquanto pausado
  expect(callsPausado).toBe(1);
  expect(pauseRun(orch.runDir, deps).message).toContain("já está pausado");

  const c = continueRun(orch.runDir, deps);
  expect(c).toMatchObject({ ok: true, state: "running" });
  const summary = await run;
  expect(summary.outcome).toBe("completed");
  expect(llm.calls).toBe(3);
  const k = kinds(orch.runDir);
  expect(k.filter((x) => x === "run_paused")).toHaveLength(1);
  expect(k.filter((x) => x === "run_pause_ack")).toHaveLength(1);
  expect(k.filter((x) => x === "run_continued")).toHaveLength(1);
  expect(k.indexOf("run_pause_ack")).toBeLessThan(k.indexOf("run_continued"));
  // o tempo pausado saiu do tempo de parede do run
  expect(orch.spend.pausedMs()).toBeGreaterThan(250);
});

test("C3: antes do ack o estado é 'pausando' (running + pausing), não 'paused'", async () => {
  const { dir, home } = projeto();
  const llm = new FakeLLM([read("a"), reply({ content: "pronto" })]);
  const orch = await start(llm, dir);
  let during: ReturnType<typeof runLiveness> | null = null;
  llm.hook = (n) => {
    if (n === 1) {
      pauseRun(orch.runDir, { home });
      during = runLiveness(orch.runDir); // o laço ainda não chegou à fronteira
    }
  };
  const run = orch.runAgentic("faça X");
  expect(await until(() => kinds(orch.runDir).includes("run_pause_ack"))).toBe(true);
  expect(during).toMatchObject({ state: "running", paused: false, pausing: true });
  continueRun(orch.runDir, { home });
  await run;
});

test("C4: hx runs rm recusa run cooperativo vivo; --force para pelo canal cooperativo, sem sinal", async () => {
  const { dir, home } = projeto();
  const llm = new FakeLLM([read("a"), read("b"), reply({ content: "nunca" })]);
  const orch = await start(llm, dir);
  let signalled = 0;
  const deps = {
    home,
    stopWaitMs: 8000,
    kill: () => {
      signalled += 1;
    },
  };
  llm.hook = (n) => {
    if (n === 1) pauseRun(orch.runDir, deps);
  };
  const run = orch.runAgentic("faça X");
  expect(await until(() => kinds(orch.runDir).includes("run_pause_ack"))).toBe(true);

  const recusa = await deleteRun(orch.runDir, {}, deps);
  expect(recusa.ok).toBe(false);
  expect(recusa.message).toContain("--force");
  expect(existsSync(orch.runDir)).toBe(true);

  const r = await deleteRun(orch.runDir, { force: true }, deps);
  expect(r.ok).toBe(true);
  expect(existsSync(orch.runDir)).toBe(false);
  expect(signalled).toBe(0);
  expect(llm.calls).toBe(1); // pausado, interrompido: nenhuma chamada nova
  const summary = await run;
  expect(summary.outcome).toBe("halted_user");
});

test("C4: --force interrompe também um run cooperativo que está andando (não pausado)", async () => {
  const { dir, home } = projeto();
  const orch = await start(new FakeLLM([]), dir);
  const deps = { home, stopWaitMs: 8000, kill: () => {} };
  // a chamada de modelo 1 demora; o pedido de parada chega durante ela
  const slow = new FakeLLM([read("a"), reply({ content: "nunca" })]);
  slow.complete = async function (this: FakeLLM) {
    this.calls += 1;
    if (this.calls === 1) await Bun.sleep(600);
    return (this as unknown as { script: LLMReply[] }).script.shift() as LLMReply;
  };
  orch.llm = slow as never;
  orch.rebuildRegistry();
  const run = orch.runAgentic("faça X");
  expect(await until(() => existsSync(join(orch.runDir, "process.json")))).toBe(true);
  const r = await deleteRun(orch.runDir, { force: true }, deps);
  expect(r.ok).toBe(true);
  expect(existsSync(orch.runDir)).toBe(false);
  expect((await run).outcome).toBe("halted_user");
  expect(slow.calls).toBe(1);
});

test("sessão interativa (o laço da TUI): send() pausa na fronteira, ack, e termina o turno ao continuar", async () => {
  const { dir, home } = projeto();
  const llm = new FakeLLM([read("a"), reply({ content: "pronto" })]);
  const orch = await start(llm, dir);
  llm.hook = (n) => {
    if (n === 1) pauseRun(orch.runDir, { home });
  };
  const { session, unsubscribe } = orch.openSession();
  const turn = session.send("oi");
  expect(await until(() => kinds(orch.runDir).includes("run_pause_ack"))).toBe(true);
  expect(runLiveness(orch.runDir)).toMatchObject({ state: "paused", alive: true });
  expect(readProcessInfo(orch.runDir)).toMatchObject({ cooperative: true });
  const n = llm.calls;
  await Bun.sleep(250);
  expect(llm.calls).toBe(n);
  continueRun(orch.runDir, { home });
  expect((await turn).outcome).toBe("settled");
  expect(llm.calls).toBe(2);
  unsubscribe();
});
