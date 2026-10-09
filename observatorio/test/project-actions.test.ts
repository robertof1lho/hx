// Esquecer/ocultar projetos (ADR-0039 do hx): o registro central (`project_forgotten`/`project_shown`)
// e a lista de ocultos (`$HX_HOME/observatorio/ocultos.json`) somem com o projeto da API; as ações
// DELETE /api/projects/<nome> e POST …/show passam pelo CLI do hx (`hx projects rm|show`).
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "../src/config.ts";
import { ACTION_HEADER, createServer, type HxCli, type HxCliResult } from "../src/server.ts";
import { discoverProjects, hiddenListPath, parseHidden } from "../src/sources/hx-index.ts";

const start = (runId: string, projectRoot: string, startedAt: string): string =>
  JSON.stringify({ v: 1, event: "start", runId, projectRoot, runDir: join(projectRoot, ".ai", "runs", runId), startedAt });
const ev = (event: string, projectRoot: string, at: string): string => JSON.stringify({ v: 1, event, projectRoot, at });
const yes = (): boolean => true;

test("projeto esquecido some; um start mais novo ou project_shown o traz de volta", () => {
  const base = [start("r1", "/p/loja", "2026-10-06T10:00:00Z"), start("r2", "/p/blog", "2026-10-06T10:01:00Z")];
  const forgot = [...base, ev("project_forgotten", "/p/loja", "2026-10-06T11:00:00Z")].join("\n");
  const v = discoverProjects(forgot, [], yes);
  expect(v.visible.map((p) => p.name)).toEqual(["blog"]);
  expect(v.hidden).toEqual([{ name: "loja", root: "/p/loja" }]);

  const back = [forgot, start("r3", "/p/loja", "2026-10-06T12:00:00Z")].join("\n");
  expect(discoverProjects(back, [], yes).visible.map((p) => p.name)).toEqual(["loja", "blog"]);
  const shown = [forgot, ev("project_shown", "/p/loja", "2026-10-06T12:00:00Z")].join("\n");
  expect(discoverProjects(shown, [], yes).hidden).toEqual([]);
  // worktree dentro do projeto esquecido também some
  const wt = [...base, start("r4", "/p/loja/.claude/worktrees/x", "2026-10-06T10:02:00Z"), ev("project_forgotten", "/p/loja", "2026-10-06T11:00:00Z")];
  expect(discoverProjects(wt.join("\n"), [], yes).visible.map((p) => p.root)).toEqual(["/p/blog"]);
});

test("lista de ocultos cobre configurados (até o show) e descobertos (até um run mais novo)", () => {
  const configured = [{ name: "hx", root: "/hx" }, { name: "web", root: "/web" }];
  const text = [start("r1", "/p/loja", "2026-10-06T10:00:00Z"), start("r2", "/hx", "2026-10-06T10:05:00Z")].join("\n");
  const hidden = parseHidden(JSON.stringify({ v: 1, projects: [{ root: "/hx", at: "2026-10-06T10:01:00Z" }, { root: "/p/loja", at: "2026-10-06T10:01:00Z" }] }));
  const v = discoverProjects(text, configured, yes, hidden);
  // o configurado fica oculto mesmo com um run mais novo; o descoberto, oculto até o próximo run
  expect(v.visible).toEqual([{ name: "web", root: "/web" }]);
  expect(v.hidden).toEqual([{ name: "hx", root: "/hx" }, { name: "loja", root: "/p/loja" }]);
  const newer = `${text}\n${start("r3", "/p/loja", "2026-10-06T11:00:00Z")}`;
  expect(discoverProjects(newer, configured, yes, hidden).visible.map((p) => p.name)).toEqual(["web", "loja"]);
  expect(parseHidden("{lixo")).toEqual([]);
  expect(hiddenListPath({ HX_HOME: "/h" }, "/home/u")).toBe("/h/observatorio/ocultos.json");
});

function setup(result: HxCliResult = { code: 0, stdout: "ok\n", stderr: "" }) {
  const home = mkdtempSync(join(tmpdir(), "obs-proj-home-"));
  const a = mkdtempSync(join(tmpdir(), "obs-proj-a-"));
  const b = mkdtempSync(join(tmpdir(), "obs-proj-b-"));
  mkdirSync(join(home, "runs"), { recursive: true });
  writeFileSync(join(home, "runs", "index.jsonl"), `${start("r1", b, "2026-10-06T10:00:00Z")}\n`);
  const calls: string[][] = [];
  const hxCli: HxCli = async (args) => {
    calls.push(args);
    return result;
  };
  const config: Config = { port: 0, projects: [{ name: "a", root: a }] };
  const app = createServer(config, undefined, { hxCli, sessions: { git: () => null } as never, env: { HX_HOME: home } });
  const bName = b.split("/").at(-1) ?? "";
  const req = (method: string, path: string, headers: Record<string, string> = { [ACTION_HEADER]: "1" }): Promise<Response> =>
    Promise.resolve(app.fetch(new Request(`http://localhost${path}`, { method, headers })));
  return { home, a, b, bName, calls, req };
}

test("DELETE /api/projects/<nome> chama hx projects rm com a raiz; runs=1 e force=1 viram flags", async () => {
  const { a, b, bName, calls, req } = setup({ code: 0, stdout: "projeto esquecido\n", stderr: "" });
  const r = await req("DELETE", "/api/projects/a");
  expect(r.status).toBe(200);
  expect(await r.json()).toEqual({ ok: true, message: "projeto esquecido" });
  await req("DELETE", `/api/projects/${bName}?runs=1&force=1`);
  await req("DELETE", "/api/projects/a?force=1"); // force sem runs não tem efeito
  expect(calls).toEqual([
    ["projects", "rm", a],
    ["projects", "rm", b, "--runs", "--force"],
    ["projects", "rm", a],
  ]);
});

test("recusa do hx vira 409; projeto inexistente 404; sem o cabeçalho 403 sem chamar o hx", async () => {
  const { calls, req } = setup({ code: 1, stdout: "", stderr: "hx: projeto /x não foi esquecido: 0 runs apagados, 1 recusado\n" });
  const r = await req("DELETE", "/api/projects/a?runs=1");
  expect(r.status).toBe(409);
  expect(((await r.json()) as { message: string }).message).toStartWith("projeto /x não foi esquecido");
  expect(calls.length).toBe(1);
  expect((await req("DELETE", "/api/projects/nada")).status).toBe(404);
  expect((await req("POST", "/api/projects/nada/show")).status).toBe(404);
  expect((await req("DELETE", "/api/projects/a", {})).status).toBe(403);
  expect((await req("POST", "/api/projects/a/show", {})).status).toBe(403);
  expect((await req("POST", "/api/projects/a")).status).toBe(405);
  expect(calls.length).toBe(1);
});

test("GET ?hidden=1 lista os ocultos; POST …/show chama hx projects show; oculto some da lista", async () => {
  const { home, a, b, bName, calls, req } = setup();
  const list = async (q = ""): Promise<{ name: string; runs: number; root?: string }[]> =>
    (await (await req("GET", `/api/projects${q}`, {})).json()) as { name: string; runs: number }[];
  expect((await list()).map((p) => p.name)).toEqual(["a", bName]);
  expect(await list("?hidden=1")).toEqual([]);

  mkdirSync(join(home, "observatorio"), { recursive: true });
  writeFileSync(join(home, "observatorio", "ocultos.json"), JSON.stringify({ v: 1, projects: [{ root: a, at: "2026-10-06T11:00:00Z" }] }));
  writeFileSync(join(home, "runs", "index.jsonl"), `${start("r1", b, "2026-10-06T10:00:00Z")}\n${ev("project_forgotten", b, "2026-10-06T11:00:00Z")}\n`, { flag: "w" });
  expect(await list()).toEqual([]);
  expect(await list("?hidden=1")).toEqual([
    { name: "a", root: a, runs: 0 },
    { name: bName, root: b, runs: 0 },
  ]);
  expect((await req("GET", "/api/projects/a/runs", {})).status).toBe(404);
  expect((await req("POST", `/api/projects/${bName}/show`)).status).toBe(200);
  expect((await req("POST", "/api/projects/a/show")).status).toBe(200);
  expect(calls).toEqual([
    ["projects", "show", b],
    ["projects", "show", a],
  ]);
});
