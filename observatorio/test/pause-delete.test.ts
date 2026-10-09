// `hx pause` e `hx runs rm` vistos pelo observatório: run pausado aparece como pausado (não parado
// nem abandonado) e run apagado some (pasta removida + linha `deleted` no índice central).
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listRunStats } from "../src/aggregates/index.ts";
import { discoveredProjects } from "../src/sources/hx-index.ts";
import { readRun } from "../src/sources/runs.ts";

const failGit = (): null => null;

function projetoComRun(pause: unknown, comFim = false): { root: string; runDir: string } {
  const root = mkdtempSync(join(tmpdir(), "obs-pausa-"));
  const runDir = join(root, ".ai", "runs", "20261008T120000-aaaaaa");
  mkdirSync(runDir, { recursive: true });
  const ts = Date.now() / 1000 - 26 * 3600;
  const linhas = [{ ts, seq: 1, kind: "agentic_run_start", task: "t" }, { ts, seq: 2, kind: "run_paused" }];
  if (comFim) linhas.push({ ts, seq: 3, kind: "agentic_run_end" });
  writeFileSync(join(runDir, "events.jsonl"), `${linhas.map((l) => JSON.stringify(l)).join("\n")}\n`);
  if (pause !== undefined) writeFileSync(join(runDir, "pause.json"), typeof pause === "string" ? pause : JSON.stringify(pause));
  return { root, runDir };
}

test("readRun: pause.json com paused=true marca o run pausado; fechado, ilegível ou terminado não", () => {
  expect(readRun(projetoComRun({ paused: true, since: 1, intervals: [] }).runDir).paused).toBe(true);
  expect(readRun(projetoComRun({ paused: false, intervals: [{ from: 1, to: 2 }] }).runDir).paused).toBe(false);
  expect(readRun(projetoComRun("{lixo").runDir).paused).toBe(false);
  expect(readRun(projetoComRun(undefined).runDir).paused).toBe(false);
  expect(readRun(projetoComRun({ paused: true }, true).runDir).paused).toBe(false);
});

test("listRunStats leva o pausado até as regras de alerta", () => {
  const { root } = projetoComRun({ paused: true, since: 1, intervals: [] });
  const [stat] = listRunStats([{ name: "p", root }], { git: failGit });
  expect(stat?.paused).toBe(true);
  expect(stat?.ended).toBe(false);
});

test("índice central: projeto cujos runs foram todos apagados some da descoberta", () => {
  const start = (runId: string, projectRoot: string): string =>
    JSON.stringify({ v: 1, event: "start", runId, projectRoot, runDir: join(projectRoot, ".ai", "runs", runId), startedAt: "2026-10-08T10:00:00Z" });
  const del = (runId: string): string => JSON.stringify({ v: 1, event: "deleted", runId, runDir: "x" });
  const text = [start("a1", "/p/a"), start("b1", "/p/b"), start("b2", "/p/b"), del("a1"), del("b1")].join("\n");
  expect(discoveredProjects(text, [], () => true)).toEqual([{ name: "b", root: "/p/b" }]);
});
