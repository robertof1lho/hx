// GET /api/runs/live: os runs em andamento de todos os projetos (tela "ao vivo" da TUI, `V`).
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "../src/server.ts";
import type { LiveRun } from "../src/sources/live.ts";

const NOW = Date.parse("2026-10-19T12:00:00Z");
const S = NOW / 1000;
const tmp = mkdtempSync(join(tmpdir(), "obs-live-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function run(root: string, runId: string, events: Record<string, unknown>[], pause = false): void {
  const dir = join(root, ".ai", "runs", runId);
  mkdirSync(dir, { recursive: true });
  const lines = events.map((e, i) => JSON.stringify({ runId, seq: i + 1, ...e }));
  writeFileSync(join(dir, "events.jsonl"), `${lines.join("\n")}\n`);
  if (pause) writeFileSync(join(dir, "pause.json"), JSON.stringify({ paused: true, since: S - 60, intervals: [] }));
}

const alfa = join(tmp, "alfa");
const beta = join(tmp, "beta");
// alfa: um vivo (com ferramenta e chamada em voo), um terminado e um abandonado (mudo há 2 dias).
run(alfa, "20261019T110000-aaaaaa", [
  { ts: S - 600, kind: "run_start", task: "vivo" },
  { ts: S - 300, kind: "tool_call", agent: "main", tool: "read_file", result: "ok" },
  { ts: S - 200, kind: "tool_call", agent: "main", tool: "bash", result: "ERROR: falhou" },
  { ts: S - 30, kind: "llm_start", agent: "main", model: "m1" },
]);
run(alfa, "20261019T100000-bbbbbb", [
  { ts: S - 4000, kind: "run_start", task: "feito" },
  { ts: S - 3000, kind: "run_end", outcome: "completed" },
]);
run(alfa, "20261017T100000-cccccc", [{ ts: S - 2 * 86400, kind: "run_start", task: "morto" }]);
// beta: um pausado há 2 dias (pausado não é abandonado).
run(beta, "20261017T090000-dddddd", [{ ts: S - 2 * 86400, kind: "run_start", task: "pausado" }], true);

const app = createServer(
  { port: 0, projects: [{ name: "alfa", root: alfa }, { name: "beta", root: beta }] },
  undefined,
  { sessions: { git: () => null }, env: { HX_HOME: join(tmp, "home") }, now: () => NOW },
);

test("lista os runs vivos e pausados de todos os projetos, com projeto, em voo e última ferramenta", async () => {
  const res = await app.fetch(new Request("http://localhost/api/runs/live"));
  expect(res.status).toBe(200);
  const body = (await res.json()) as LiveRun[];
  expect(body.map((r) => `${r.project}/${r.runId}`)).toEqual(["alfa/20261019T110000-aaaaaa", "beta/20261017T090000-dddddd"]);
  const [vivo, pausado] = body;
  expect(vivo?.paused).toBe(false);
  expect(vivo?.outcome).toBe("running");
  expect(vivo?.inFlight).toEqual({ agent: "main", model: "m1", since: new Date((S - 30) * 1000).toISOString() });
  expect(vivo?.lastTool).toEqual({ tool: "bash", at: new Date((S - 200) * 1000).toISOString(), error: true });
  expect(pausado?.paused).toBe(true);
  expect(pausado?.inFlight).toBeNull();
  expect(pausado?.lastTool).toBeNull();
});

test("sem run vivo: lista vazia", async () => {
  const vazio = createServer({ port: 0, projects: [{ name: "x", root: join(tmp, "nada") }] }, undefined, {
    sessions: { git: () => null },
    env: { HX_HOME: join(tmp, "home") },
    now: () => NOW,
  });
  const res = await vazio.fetch(new Request("http://localhost/api/runs/live"));
  expect(await res.json()).toEqual([]);
});

test("rota exata: /api/runs/live/x é 404", async () => {
  const res = await app.fetch(new Request("http://localhost/api/runs/live/x"));
  expect(res.status).toBe(404);
});
