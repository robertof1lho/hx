// `hx runs rename <runId> "<nome>"` e o nome do run no registro central e no `hx stats` (N3, N4).
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { USAGE_LINES } from "../../src/cli-commands/help.ts";
import { runsAdminCommand } from "../../src/cli-commands/runs-admin.ts";
import { collectStats, formatStats } from "../../src/cli-commands/stats.ts";
import { EventLog } from "../../src/kernel/events.ts";
import { attachRunIndex, readRunIndex, runIndexPath } from "../../src/observability/run-index.ts";
import { RunRecords } from "../../src/orchestrator/run-records.ts";

const tmp = (p: string): string => mkdtempSync(join(tmpdir(), p));
const jsonl = (rows: object[]) => `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`;

function io() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) } };
}

function runFixture(project: string, id: string): string {
  const runDir = join(project, ".ai", "runs", id);
  mkdirSync(runDir, { recursive: true });
  writeFileSync(
    join(runDir, "events.jsonl"),
    jsonl([
      { ts: 1, runId: id, seq: 1, kind: "run_start", task: "corrige o parser" },
      { ts: 2, runId: id, seq: 2, kind: "run_named", name: "corrige o parser", source: "text" },
    ]),
  );
  writeFileSync(join(runDir, "report.json"), JSON.stringify({ runId: id, outcome: "completed" }));
  writeFileSync(join(runDir, "state.json"), JSON.stringify({ runId: id, phase: "DONE" }));
  return runDir;
}

test("N4: hx runs rename grava o nome no report, state, events, name.json e registro", async () => {
  const home = tmp("hx-rn-home-");
  const project = tmp("hx-rn-proj-");
  const id = "20261014T131652-88b498";
  const runDir = runFixture(project, id);
  const a = io();
  expect(
    await runsAdminCommand("runs", ["rename", id, "Testes visuais"], project, { home }, a.io),
  ).toBe(0);
  expect(a.out.join()).toContain("Testes visuais");
  const want = { name: "Testes visuais", nameSource: "manual" };
  expect(JSON.parse(readFileSync(join(runDir, "report.json"), "utf8"))).toMatchObject(want);
  expect(JSON.parse(readFileSync(join(runDir, "state.json"), "utf8"))).toMatchObject(want);
  expect(JSON.parse(readFileSync(join(runDir, "name.json"), "utf8")).name).toBe("Testes visuais");
  const last = readFileSync(join(runDir, "events.jsonl"), "utf8").trim().split("\n").at(-1) ?? "";
  expect(JSON.parse(last)).toMatchObject({
    kind: "run_named",
    seq: 3,
    name: "Testes visuais",
    source: "manual",
  });
  const lines = readFileSync(runIndexPath(home), "utf8").trim().split("\n");
  expect(JSON.parse(lines.at(-1) ?? "{}")).toMatchObject({
    event: "named",
    runId: id,
    name: "Testes visuais",
    source: "manual",
  });
  // O run vivo grava o report depois: o nome manual (name.json) vence o que ele tinha.
  const records = new RunRecords(
    id,
    runDir,
    new EventLog(runDir, { echo: false }),
    { toJSON: () => ({}) } as never,
    [],
    { summary: () => null } as never,
  );
  records.name = { name: "derivado", source: "text" };
  expect(records.currentName()).toEqual({ name: "Testes visuais", source: "manual" });
});

test("N4: rename sem nome, com runId inválido ou de run inexistente falha; uso no hx help", async () => {
  const home = tmp("hx-rn-home-");
  const project = tmp("hx-rn-proj-");
  const a = io();
  expect(
    await runsAdminCommand("runs", ["rename", "20261014T000000-aaaaaa"], project, { home }, a.io),
  ).toBe(2);
  expect(a.err.join()).toContain('hx runs rename <runId> "<nome>"');
  expect(await runsAdminCommand("runs", ["rename", "../x", "n"], project, { home }, a.io)).toBe(2);
  const b = io();
  expect(
    await runsAdminCommand(
      "runs",
      ["rename", "20261014T000000-aaaaaa", "n"],
      project,
      { home },
      b.io,
    ),
  ).toBe(1);
  expect(b.err.join()).toContain("não encontrado");
  expect(existsSync(join(project, ".ai", "runs", "20261014T000000-aaaaaa", "name.json"))).toBe(
    false,
  );
  expect(USAGE_LINES.some(([c, u]) => c === "runs" && u.startsWith("hx runs rename <runId>"))).toBe(
    true,
  );
});

test("N3: o registro central guarda o nome do run (start, depois named; o último vale)", () => {
  const home = tmp("hx-rn-home-");
  const project = tmp("hx-rn-proj-");
  const log = new EventLog(join(project, ".ai", "runs", "r1"), { echo: false });
  attachRunIndex(log, { home, projectRoot: project });
  log.emit("run_named", { name: "antes do início", source: "text" }); // sem start: ignorado
  log.emit("run_start", { runId: "r1", task: "## Goal\nFaz X." });
  log.emit("run_named", { name: "Faz X", source: "goal" });
  log.emit("run_named", { name: "Faz X direito", source: "llm" });
  const events = readFileSync(runIndexPath(home), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l).event);
  expect(events).toEqual(["start", "named", "named"]);
  expect(readRunIndex(home)[0]).toMatchObject({ name: "Faz X direito", nameSource: "llm" });
});

test("N3: hx stats lista os runs com o nome (derivado da tarefa em run antigo)", () => {
  const root = tmp("hx-rn-stats-");
  const runs = join(root, ".ai", "runs");
  mkdirSync(join(runs, "20261001T000000-aaaaaa"), { recursive: true });
  writeFileSync(
    join(runs, "20261001T000000-aaaaaa", "events.jsonl"),
    jsonl([{ kind: "run_start", task: "Implement the task in .ai/tasks/t58-cards-rendimento.md" }]),
  );
  mkdirSync(join(runs, "20261002T000000-bbbbbb"), { recursive: true });
  writeFileSync(
    join(runs, "20261002T000000-bbbbbb", "report.json"),
    JSON.stringify({ outcome: "completed", name: "Cards de rendimento", nameSource: "llm" }),
  );
  const s = collectStats(runs);
  expect(s.runs).toEqual([
    { runId: "20261002T000000-bbbbbb", name: "Cards de rendimento", outcome: "completed" },
    { runId: "20261001T000000-aaaaaa", name: "t58 cards rendimento", outcome: null },
  ]);
  const text = formatStats(s);
  expect(text).toContain("runs recentes (2 de 2):");
  expect(text).toContain("20261002T000000-bbbbbb  Cards de rendimento  [completed]");
});
