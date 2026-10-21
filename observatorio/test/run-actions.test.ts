// Ações sobre um run pela API: POST …/pause, POST …/continue e DELETE …/runs/<id>[?force=1].
// Passam pelo CLI do hx com argv explícito (aqui um falso que só registra); o hx real decide.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_HX_ROOT, type Config } from "../src/config.ts";
import { ACTION_HEADER, createServer, hxCommand, realHxCli, type HxCli, type HxCliResult } from "../src/server.ts";

const RUN = "20261008T120000-abcdef";

function setup(result: HxCliResult = { code: 0, stdout: "ok\n", stderr: "" }) {
  const root = mkdtempSync(join(tmpdir(), "obs-acao-"));
  mkdirSync(join(root, ".ai", "runs", RUN), { recursive: true });
  writeFileSync(join(root, ".ai", "runs", RUN, "events.jsonl"), "");
  const calls: string[][] = [];
  const hxCli: HxCli = async (args) => {
    calls.push(args);
    return result;
  };
  const config: Config = { port: 0, projects: [{ name: "p", root }] };
  const app = createServer(config, undefined, { hxCli, sessions: { git: () => null } as never, env: { HX_HOME: join(root, "hx-home-vazio") } });
  const req = (method: string, path: string, headers: Record<string, string> = { [ACTION_HEADER]: "1" }): Promise<Response> =>
    Promise.resolve(app.fetch(new Request(`http://localhost${path}`, { method, headers })));
  return { root, calls, req };
}

test("pause e continue chamam o hx com o runId e a raiz do worktree do run", async () => {
  const { root, calls, req } = setup({ code: 0, stdout: `run ${RUN} pausado por SIGSTOP\n`, stderr: "" });
  const r = await req("POST", `/api/projects/p/runs/${RUN}/pause`);
  expect(r.status).toBe(200);
  expect(await r.json()).toEqual({ ok: true, message: `run ${RUN} pausado por SIGSTOP` });
  await req("POST", `/api/projects/p/runs/${RUN}/continue`);
  expect(calls).toEqual([
    ["pause", RUN, "--root", root],
    ["continue", RUN, "--root", root],
  ]);
});

test("DELETE apaga pelo hx; ?force=1 repassa --force; recusa do hx vira 409 com a mensagem", async () => {
  const { root, calls, req } = setup({ code: 1, stdout: "", stderr: `hx: run ${RUN} está rodando: interrompa antes (hx_interrupt) ou use --force\n` });
  const r = await req("DELETE", `/api/projects/p/runs/${RUN}`);
  expect(r.status).toBe(409);
  const body = (await r.json()) as { ok: boolean; message: string };
  expect(body.ok).toBe(false);
  expect(body.message).toStartWith(`run ${RUN} está rodando`);
  await req("DELETE", `/api/projects/p/runs/${RUN}?force=1`);
  expect(calls).toEqual([
    ["runs", "rm", RUN, "--root", root],
    ["runs", "rm", RUN, "--root", root, "--force"],
  ]);
});

test("rotas inválidas não chamam o hx: run ou projeto inexistente, runId ruim, verbo errado", async () => {
  const { calls, req } = setup();
  expect((await req("POST", "/api/projects/p/runs/20261008T000000-ffffff/pause")).status).toBe(404);
  expect((await req("POST", `/api/projects/nada/runs/${RUN}/pause`)).status).toBe(404);
  expect((await req("POST", "/api/projects/p/runs/a%20b/pause")).status).toBe(400);
  expect((await req("POST", `/api/projects/p/runs/${RUN}/apagar`)).status).toBe(405);
  expect((await req("DELETE", `/api/projects/p/runs/${RUN}/pause`)).status).toBe(405);
  expect((await req("PUT", `/api/projects/p/runs/${RUN}`)).status).toBe(405);
  expect((await req("POST", "/api/projects")).status).toBe(404);
  // sem o cabeçalho próprio (POST simples de um site no navegador): recusado antes de tudo
  expect((await req("POST", `/api/projects/p/runs/${RUN}/pause`, {})).status).toBe(403);
  expect((await req("DELETE", `/api/projects/p/runs/${RUN}`, {})).status).toBe(403);
  expect(calls).toEqual([]);
});

test("o hx sai do checkout configurado (bun <raiz>/src/cli.ts) ou do PATH sem o fonte", () => {
  expect(hxCommand("/r", (p) => p === "/r/src/cli.ts")).toEqual([process.execPath, "/r/src/cli.ts"]);
  expect(hxCommand("/r", () => false, {})).toEqual(["hx"]);
});

test("no binário do hx (sem o fonte), a API chama o próprio executável que a subiu (HX_EXE)", () => {
  expect(hxCommand("/$bunfs/root", () => false, { HX_EXE: "/usr/local/bin/hx" })).toEqual(["/usr/local/bin/hx"]);
  // com HX_EXE (API subida pelo binário) o binário vence mesmo havendo checkout: no binário compilado
  // process.execPath é o próprio hx, e `hx <raiz>/src/cli.ts runs rm …` virava "comando desconhecido"
  expect(hxCommand("/r", (p) => p === "/r/src/cli.ts", { HX_EXE: "/x/hx" })).toEqual(["/x/hx"]);
});

test("realHxCli roda o CLI do hx do repositório que contém o observatório (argv, sem shell)", async () => {
  const { root } = setup();
  const r = await realHxCli(DEFAULT_HX_ROOT)(["continue", RUN, "--root", root]);
  expect(r.code).toBe(1);
  expect(r.stderr).toContain("não está pausado");
}, 20_000);
