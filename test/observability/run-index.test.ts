// Registro central de runs (observatório): todo run, headless ou não, entra em
// `$HX_HOME/runs/index.jsonl`, para o observatório achar projetos que não estão configurados.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import { EventLog } from "../../src/kernel/events.ts";
import type { LLMReply } from "../../src/kernel/llm.ts";
import { readProcessInfo } from "../../src/kernel/pause.ts";
import {
  KILLED_OUTCOME,
  type RunIndexEntry,
  appendRunIndexDeleted,
  attachRunIndex,
  deadOpenRuns,
  readRunIndex,
  reapDeadRuns,
  runIndexPath,
} from "../../src/observability/run-index.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";

const tmp = (p: string): string => mkdtempSync(join(tmpdir(), p));

test("registra início e fim de um run uma vez só, com projeto, pasta e desfecho", () => {
  const home = tmp("hx-ri-home-");
  const project = tmp("hx-ri-proj-");
  const log = new EventLog(join(project, ".ai", "runs", "r1"), { echo: false });
  attachRunIndex(log, { home, projectRoot: project });
  log.emit("agentic_run_start", { runId: "r1", task: "# Objetivo\nfazer X" });
  log.emit("agentic_run_start", { runId: "r1", task: "de novo" });
  log.emit("tool_call", { agent: "manager" });
  log.emit("agentic_run_end", { runId: "r1", outcome: "completed" });
  const lines = readFileSync(runIndexPath(home), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  expect(lines.map((l) => l.event)).toEqual(["start", "end"]);
  expect(lines[0]).toMatchObject({
    runId: "r1",
    projectRoot: project,
    mode: "agentic",
    task: "fazer X",
  });
  expect(lines[0].runDir).toBe(join(project, ".ai", "runs", "r1"));
  expect(lines[1]).toMatchObject({ runId: "r1", outcome: "completed" });
  const runs = readRunIndex(home);
  expect(runs).toHaveLength(1);
  expect(runs[0]).toMatchObject({ runId: "r1", projectRoot: project, outcome: "completed" });
});

test("falha ao gravar o registro nunca derruba o run", () => {
  const home = tmp("hx-ri-ro-");
  writeFileSync(join(home, "runs"), "um arquivo no lugar da pasta");
  const log = new EventLog(join(tmp("hx-ri-p-"), "r2"), { echo: false });
  attachRunIndex(log, { home, projectRoot: "/x" });
  expect(() => log.emit("run_start", { runId: "r2", task: "t" })).not.toThrow();
});

test("readRunIndex ignora linha corrompida e devolve o mais novo primeiro", () => {
  const home = tmp("hx-ri-read-");
  mkdirSync(join(home, "runs"), { recursive: true });
  writeFileSync(
    runIndexPath(home),
    [
      JSON.stringify({
        v: 1,
        event: "start",
        runId: "a",
        projectRoot: "/p",
        runDir: "/p/.ai/runs/a",
        startedAt: "2026-10-06T10:00:00.000Z",
      }),
      "{lixo",
      JSON.stringify({
        v: 1,
        event: "start",
        runId: "b",
        projectRoot: "/q",
        runDir: "/q/.ai/runs/b",
        startedAt: "2026-10-06T11:00:00.000Z",
      }),
    ].join("\n"),
  );
  expect(readRunIndex(home).map((r) => r.runId)).toEqual(["b", "a"]);
});

test("um run agêntico headless entra no registro e o report guarda a mensagem final do manager", async () => {
  const home = tmp("hx-ri-orch-home-");
  const prev = process.env.HX_HOME;
  process.env.HX_HOME = home;
  try {
    const d = tmp("hx-ri-orch-");
    mkdirSync(join(d, ".ai", "agents"), { recursive: true });
    writeFileSync(
      join(d, ".ai", "agents", "manager.md"),
      "---\nname: manager\ndescription: gerente\ntools: read_file\n---\nvocê é o gerente\n",
    );
    writeFileSync(
      join(d, "config.toml"),
      '[operations]\nbackend = "local"\n[models]\nmain = "fake/m"\n',
    );
    const orch = await Orchestrator.create(await loadConfig(d), { echo: false });
    const reply: LLMReply = {
      content: "| C1 | feito |",
      toolCalls: [],
      raw: null,
      usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 },
      provider: null,
    };
    orch.llm = { defaultModel: "fake/m", complete: async () => reply } as never;
    orch.rebuildRegistry();
    const s = await orch.runAgentic("faça X");
    const report = JSON.parse(readFileSync(join(s.runDir, "report.json"), "utf8"));
    expect(report.finalMessage).toBe("| C1 | feito |");
    const runs = readRunIndex(home);
    expect(runs[0]).toMatchObject({
      runId: s.runId,
      projectRoot: d,
      mode: "agentic",
      outcome: "completed",
    });
  } finally {
    if (prev === undefined) Reflect.deleteProperty(process.env, "HX_HOME");
    else process.env.HX_HOME = prev;
  }
});

test("o resumo da tarefa pula os cabeçalhos em inglês do formato TAREFA", () => {
  const home = tmp("hx-ri-home-");
  const project = tmp("hx-ri-proj-");
  const log = new EventLog(join(project, ".ai", "runs", "r2"), { echo: false });
  attachRunIndex(log, { home, projectRoot: project });
  log.emit("agentic_run_start", {
    runId: "r2",
    task: "## Goal\n\nAdd the export button\n\n## Context\n- src/ui.ts",
  });
  const [start] = readFileSync(runIndexPath(home), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  expect(start).toMatchObject({ runId: "r2", task: "Add the export button" });
});

test("linha `deleted` (hx runs rm) tira o run da leitura do registro", () => {
  const home = tmp("hx-ri-del-");
  mkdirSync(join(home, "runs"), { recursive: true });
  const start = (runId: string) =>
    JSON.stringify({
      v: 1,
      event: "start",
      runId,
      projectRoot: "/p",
      runDir: `/p/.ai/runs/${runId}`,
      startedAt: "2026-10-06T10:00:00.000Z",
    });
  writeFileSync(runIndexPath(home), `${start("a")}\n${start("b")}\n`);
  appendRunIndexDeleted(home, { runId: "a", runDir: "/p/.ai/runs/a" });
  expect(readRunIndex(home).map((r) => r.runId)).toEqual(["b"]);
});

test("run governado (hx run/resume/onboard) grava pid e starttime no process.json; sem guard, cooperativo", async () => {
  const prev = process.env.HX_HOME;
  process.env.HX_HOME = tmp("hx-ri-proc-home-");
  try {
    const d = tmp("hx-ri-proc-");
    writeFileSync(join(d, "config.toml"), '[operations]\nbackend = "local"\n');
    const cfg = await loadConfig(d);
    const guard = {
      report: { cgroup: false, unit: null, nested: false } as never,
      admission: () => ({ ok: true }) as never,
      oomKilled: () => false,
    };
    const governed = await Orchestrator.create(cfg, { echo: false, resources: guard });
    governed.log.emit("agentic_run_start", { task: "t" });
    const info = readProcessInfo(governed.runDir);
    expect(info?.pid).toBe(process.pid);
    if (existsSync("/proc/self/stat")) expect(info?.procStart).toMatch(/^\d+$/);
    expect(info?.unit).toBeUndefined();
    expect(info?.cooperative).toBeUndefined();

    const free = await Orchestrator.create(cfg, { echo: false });
    free.log.emit("agentic_run_start", { task: "t" });
    // Processo hospedeiro (MCP em processo, sessão interativa): pausa só cooperativa.
    expect(readProcessInfo(free.runDir)).toMatchObject({ pid: process.pid, cooperative: true });
  } finally {
    if (prev === undefined) Reflect.deleteProperty(process.env, "HX_HOME");
    else process.env.HX_HOME = prev;
  }
});

// R3 (OOM): um run cujo processo morreu sem `end` é fechado como `halted_killed`.
const entry = (o: Partial<RunIndexEntry>): RunIndexEntry => ({
  runId: "r",
  projectRoot: "/p",
  runDir: "/p/.ai/runs/r",
  mode: "agentic",
  task: "t",
  startedAt: "2026-10-21T00:00:00Z",
  endedAt: null,
  outcome: null,
  ...o,
});

test("deadOpenRuns: só os abertos com pid gravado e morto", () => {
  const runs = [
    entry({ runId: "morto", pid: 11 }),
    entry({ runId: "vivo", pid: 22 }),
    entry({ runId: "fechado", pid: 11, endedAt: "x", outcome: "completed" }),
    entry({ runId: "sem-pid" }),
  ];
  const dead = deadOpenRuns(runs, (pid) => pid === 22);
  expect(dead.map((r) => r.runId)).toEqual(["morto"]);
});

test("reapDeadRuns fecha no registro com halted_killed; o próximo start também fecha", () => {
  const home = tmp("hx-ri-reap-");
  mkdirSync(join(home, "runs"), { recursive: true });
  const start = (runId: string, pid?: number) =>
    JSON.stringify({
      v: 1,
      event: "start",
      runId,
      projectRoot: "/p",
      runDir: `/p/.ai/runs/${runId}`,
      mode: "agentic",
      task: "t",
      startedAt: `2026-10-21T00:00:0${runId.length}Z`,
      ...(pid !== undefined ? { pid } : {}),
    });
  writeFileSync(
    runIndexPath(home),
    `${[start("a", 999_999_1), start("bb", process.pid)].join("\n")}\n`,
  );
  expect(reapDeadRuns(home, (pid) => pid === process.pid)).toEqual(["a"]);
  const a = readRunIndex(home).find((r) => r.runId === "a");
  expect(a).toMatchObject({ outcome: KILLED_OUTCOME, pid: 999_999_1 });
  expect(a?.endedAt).not.toBeNull();
  const line = readFileSync(runIndexPath(home), "utf8").trim().split("\n").pop() ?? "";
  expect(JSON.parse(line)).toMatchObject({ event: "end", runId: "a", reason: "process died" });
  // Idempotente: o já fechado não ganha outra linha.
  expect(reapDeadRuns(home, () => false)).toEqual(["bb"]);
  expect(reapDeadRuns(home, () => false)).toEqual([]);

  // O start de um run novo grava o pid e fecha os mortos (pid real inexistente).
  writeFileSync(runIndexPath(home), `${start("ccc", 2_147_483_000)}\n`);
  const log = new EventLog(join(tmp("hx-ri-reap-p-"), ".ai", "runs", "r9"), { echo: false });
  attachRunIndex(log, { home, projectRoot: "/p" });
  log.emit("agentic_run_start", { runId: "r9", task: "x" });
  const runs = readRunIndex(home);
  expect(runs.find((r) => r.runId === "ccc")?.outcome).toBe(KILLED_OUTCOME);
  expect(runs.find((r) => r.runId === "r9")?.pid).toBe(process.pid);
});
