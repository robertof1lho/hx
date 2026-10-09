// `hx pause` / `hx continue`: estado em `pause.json`, relógio de pausa que o run desconta dos
// limites (parede e ociosidade) e a numeração do EventLog depois de linhas gravadas por fora.
import { expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Spend } from "../../src/kernel/budget.ts";
import { EventLog } from "../../src/kernel/events.ts";
import { watchIdle } from "../../src/kernel/idle.ts";
import {
  freezableScope,
  mergeProcessInfo,
  pauseClock,
  pausedMsOf,
  readPause,
  readProcessInfo,
  writePause,
} from "../../src/kernel/pause.ts";

const tmp = (p: string): string => mkdtempSync(join(tmpdir(), p));

test("pause.json ausente ou ilegível = nunca pausado; soma fechadas + aberta", () => {
  const dir = tmp("hx-pause-");
  expect(readPause(dir).paused).toBe(false);
  writeFileSync(join(dir, "pause.json"), "{lixo");
  expect(readPause(dir)).toMatchObject({ paused: false, intervals: [] });
  writePause(dir, {
    paused: true,
    since: 10_000,
    method: "signals",
    target: "pids:1",
    cgroup: null,
    intervals: [
      { from: 0, to: 1000 },
      { from: 2000, to: 2500 },
    ],
  });
  const st = readPause(dir);
  expect(st.paused).toBe(true);
  expect(pausedMsOf(st, 10_400)).toBe(1000 + 500 + 400);
});

test("Spend desconta do tempo de parede só a pausa ocorrida depois de ligar o relógio", () => {
  const dir = tmp("hx-pause-spend-");
  // Pausa antiga (sessão anterior reaberta por hx resume): não conta.
  writePause(dir, {
    paused: false,
    since: null,
    method: null,
    target: null,
    cgroup: null,
    intervals: [{ from: 0, to: 60_000 }],
  });
  const spend = new Spend();
  spend.setPauseClock(pauseClock(dir));
  expect(spend.pausedMs()).toBe(0);
  const before = spend.elapsedSeconds;
  const t = Date.now();
  writePause(dir, {
    paused: false,
    since: null,
    method: null,
    target: null,
    cgroup: null,
    intervals: [
      { from: 0, to: 60_000 },
      { from: t - 5000, to: t },
    ],
  });
  expect(spend.pausedMs()).toBe(5000);
  // o tempo de parede andou ~0 e a pausa de 5 s saiu dele (piso em zero não existe: fica negativo
  // só neste teste artificial, porque a pausa é anterior ao relógio)
  expect(spend.elapsedSeconds).toBeLessThan(before - 4.9);
  expect((spend.toJSON() as { pausedS?: number }).pausedS).toBe(5);
});

test("watchdog ocioso com o relógio de pausa não dispara pelo tempo pausado", async () => {
  const dir = tmp("hx-pause-idle-");
  const log = new EventLog(join(dir, "run"), { echo: false });
  let fake = 0;
  let paused = 0;
  let fired = 0;
  const disarm = watchIdle(log, 0.1, () => fired++, { now: () => fake - paused });
  fake += 5000; // 5 s de parede…
  paused += 5000; // …todos pausados
  await Bun.sleep(60);
  expect(fired).toBe(0);
  fake += 200; // 200 ms ativos sem evento: passa do limite de 100 ms
  await Bun.sleep(60);
  expect(fired).toBe(1);
  disarm();
});

test("EventLog continua a numeração depois de eventos gravados por outro processo", () => {
  const dir = join(tmp("hx-pause-seq-"), "r1");
  const log = new EventLog(dir, { echo: false });
  log.emit("a");
  log.emit("b");
  appendFileSync(
    join(dir, "events.jsonl"),
    `${JSON.stringify({ ts: 1, runId: "r1", seq: 3, kind: "run_paused" })}\n${JSON.stringify({ ts: 2, runId: "r1", seq: 4, kind: "run_continued" })}\n`,
  );
  log.emit("c");
  const seqs = readFileSync(join(dir, "events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => (JSON.parse(l) as { seq: number }).seq);
  expect(seqs).toEqual([1, 2, 3, 4, 5]);
});

test("process.json: mescla sem apagar o que o MCP gravou; pid inválido = null", () => {
  const dir = tmp("hx-pause-proc-");
  writeFileSync(join(dir, "process.json"), JSON.stringify({ pid: 42, mode: "agentic" }));
  mergeProcessInfo(dir, { pid: 42, procStart: "123", unit: "hx-run-42-ab.scope" });
  expect(readProcessInfo(dir)).toEqual({
    pid: 42,
    mode: "agentic",
    procStart: "123",
    unit: "hx-run-42-ab.scope",
  });
  writeFileSync(join(dir, "process.json"), JSON.stringify({ pid: -1 }));
  expect(readProcessInfo(dir)).toBeNull();
});

test("só o scope criado pelo próprio run é congelável (nunca o do pai nem outro qualquer)", () => {
  const proc = tmp("hx-pause-fakeproc-");
  const cg = (pid: number, path: string) => {
    mkdirSync(join(proc, String(pid)), { recursive: true });
    writeFileSync(join(proc, String(pid), "cgroup"), `0::${path}\n`);
  };
  cg(10, "/user.slice/app.slice/hx-run-10-abcd.scope");
  cg(11, "/user.slice/app.slice/hx-run-10-abcd.scope");
  cg(12, "/user.slice/app.slice/app-Hyprland.scope");
  expect(freezableScope({ pid: 10 }, proc)).toEqual({
    unit: "hx-run-10-abcd.scope",
    path: "/user.slice/app.slice/hx-run-10-abcd.scope",
  });
  expect(freezableScope({ pid: 11 }, proc)).toBeNull(); // filho no scope do pai
  expect(freezableScope({ pid: 10, nested: true }, proc)).toBeNull();
  expect(freezableScope({ pid: 10, unit: "hx-run-10-outro.scope" }, proc)).toBeNull();
  expect(freezableScope({ pid: 12 }, proc)).toBeNull();
});
