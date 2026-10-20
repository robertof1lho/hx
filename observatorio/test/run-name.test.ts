// Nome curto do run na API (lista e detalhe): o último `run_named`, o `name` do report, ou o
// derivado da tarefa para run antigo, marcado como derivado.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "../src/server.ts";
import { readRun } from "../src/sources/runs.ts";

const root = mkdtempSync(join(tmpdir(), "obs-nome-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const jsonl = (rows: object[]) => `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`;

function run(id: string, events: object[], report?: object): string {
  const dir = join(root, ".ai", "runs", id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "events.jsonl"), jsonl(events));
  if (report) writeFileSync(join(dir, "report.json"), JSON.stringify(report));
  return dir;
}

const NOVO = "20261014T131652-88b498";
const ANTIGO = "20261005T012820-368612";
const SO_REPORT = "20261006T000000-aaaaaa";
run(NOVO, [
  { ts: 1, seq: 1, kind: "agentic_run_start", task: "Implement the task in .ai/tasks/t73-testes-visuais.md (read it in full first)." },
  { ts: 2, seq: 2, kind: "run_named", name: "t73 testes visuais", source: "task-file" },
  { ts: 3, seq: 3, kind: "run_named", name: "Testes visuais do app", source: "llm" },
]);
run(ANTIGO, [
  { ts: 1, seq: 1, kind: "run_start", task: "# T64: Patrimônio card notes are cut, and the page overflows by 1 px\n\n## Goal\nEvery note fits." },
  { ts: 2, seq: 2, kind: "run_end", outcome: "completed" },
]);
run(
  SO_REPORT,
  [{ ts: 1, seq: 1, kind: "run_start", task: "corrige o parser" }],
  { outcome: "completed", name: "Parser de TOML", nameSource: "manual" },
);

describe("nome do run", () => {
  test("o último run_named vale (o do modelo depois do derivado)", () => {
    expect(readRun(join(root, ".ai", "runs", NOVO))).toMatchObject({
      name: "Testes visuais do app",
      nameSource: "llm",
      nameDerived: false,
    });
  });

  test("sem run_named, o name do report", () => {
    expect(readRun(join(root, ".ai", "runs", SO_REPORT))).toMatchObject({
      name: "Parser de TOML",
      nameSource: "manual",
      nameDerived: false,
    });
  });

  test("run antigo sem nome: derivado da tarefa pela regra do hx, marcado como derivado", () => {
    expect(readRun(join(root, ".ai", "runs", ANTIGO))).toMatchObject({
      name: "T64: Patrimônio card notes are cut, and the page",
      nameSource: "text",
      nameDerived: true,
    });
  });

  test("a API devolve o nome na lista e no detalhe", async () => {
    const app = createServer({ port: 0, projects: [{ name: "p", root }] });
    const get = (path: string): Response => app.fetch(new Request(`http://localhost${path}`)) as Response;
    const lista = (await get("/api/projects/p/runs").json()) as { runId: string; name: string }[];
    expect(Object.fromEntries(lista.map((r) => [r.runId, r.name]))).toEqual({
      [NOVO]: "Testes visuais do app",
      [ANTIGO]: "T64: Patrimônio card notes are cut, and the page",
      [SO_REPORT]: "Parser de TOML",
    });
    const detalhe = (await get(`/api/projects/p/runs/${NOVO}`).json()) as { summary: { name: string } };
    expect(detalhe.summary.name).toBe("Testes visuais do app");
  });
});
