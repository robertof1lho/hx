import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoveredProjects, hxRunsIndexPath } from "../src/sources/hx-index.ts";
import { deriveTask } from "../src/sources/runs.ts";
import { createServer } from "../src/server.ts";

const start = (runId: string, projectRoot: string, startedAt: string): string =>
  JSON.stringify({ v: 1, event: "start", runId, projectRoot, runDir: join(projectRoot, ".ai", "runs", runId), startedAt });

test("tarefa no formato TAREFA mostra a linha do objetivo, não o título", () => {
  expect(deriveTask("## Objetivo\nResponder X.\n\n## Contexto\n...")).toBe("Responder X.");
  expect(deriveTask("# Corrigir o parser\ndetalhes")).toBe("Corrigir o parser");
  expect(deriveTask("## Goal\nAnswer X.\n\n## Context\n...")).toBe("Answer X.");
});

test("o índice do hx fica em $HX_HOME ou em ~/.hx", () => {
  expect(hxRunsIndexPath({ HX_HOME: "/h" }, "/home/u")).toBe("/h/runs/index.jsonl");
  expect(hxRunsIndexPath({}, "/home/u")).toBe("/home/u/.hx/runs/index.jsonl");
});

test("projetos descobertos: sem duplicar os configurados nem os worktrees deles, nome sem colisão", () => {
  const text = [
    start("r1", "/p/loja", "2026-10-06T10:00:00Z"),
    start("r2", "/hx/.claude/worktrees/feat", "2026-10-06T10:01:00Z"),
    start("r3", "/hx", "2026-10-06T10:02:00Z"),
    "{lixo",
    start("r4", "/q/loja", "2026-10-06T10:03:00Z"),
    start("r5", "/sumiu", "2026-10-06T10:04:00Z"),
    start("r6", "/p/loja", "2026-10-06T10:05:00Z"),
  ].join("\n");
  const found = discoveredProjects(text, [{ name: "hx", root: "/hx" }], (p) => p !== "/sumiu");
  expect(found).toEqual([
    { name: "loja", root: "/p/loja" },
    { name: "loja@q", root: "/q/loja" },
  ]);
});

test("a API lista o projeto que só rodou headless, com os runs dele", async () => {
  const home = mkdtempSync(join(tmpdir(), "obs-hxhome-"));
  const proj = mkdtempSync(join(tmpdir(), "obs-headless-"));
  const runDir = join(proj, ".ai", "runs", "20261007T000000-abcdef");
  mkdirSync(runDir, { recursive: true });
  writeFileSync(
    join(runDir, "events.jsonl"),
    `${JSON.stringify({ ts: 1, seq: 1, kind: "agentic_run_start", task: "fazer X" })}\n${JSON.stringify({ ts: 2, seq: 2, kind: "agentic_run_end", outcome: "completed" })}\n`,
  );
  mkdirSync(join(home, "runs"), { recursive: true });
  writeFileSync(join(home, "runs", "index.jsonl"), `${start("20261007T000000-abcdef", proj, "2026-10-07T00:00:00Z")}\n`);
  const app = createServer({ port: 0, projects: [] }, undefined, { env: { HX_HOME: home } });
  const res = await app.fetch(new Request("http://x/api/projects"));
  const list = (await res.json()) as { name: string; runs: number }[];
  const name = proj.split("/").at(-1) ?? "";
  expect(list).toContainEqual({ name, runs: 1 });
  const runs = await (await app.fetch(new Request(`http://x/api/projects/${name}/runs`))).json();
  expect(JSON.stringify(runs)).toContain("20261007T000000-abcdef");
});
