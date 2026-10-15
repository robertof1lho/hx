// `hx pause|continue|runs rm` (argv, pasta do run, código de saída) e `hx observatorio`.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  OBSERVATORIO_SEM_FONTE,
  observatorioCommand,
  observatorioServe,
  projectsAdminCommand,
  runsAdminCommand,
} from "../../src/cli-commands/runs-admin.ts";
import { readHidden } from "../../src/observability/project-admin.ts";
import { readRunIndex, runIndexPath } from "../../src/observability/run-index.ts";
import { getBuildInfo } from "../../src/version.ts";

const tmp = (p: string): string => mkdtempSync(join(tmpdir(), p));
const HX_ROOT = resolve(import.meta.dir, "..", "..");

function io() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) } };
}

test("uso e runId inválido saem com 2; run inexistente com 1 e mensagem", async () => {
  const home = tmp("hx-ra-home-");
  const a = io();
  expect(await runsAdminCommand("pause", [], ".", { home }, a.io)).toBe(2);
  expect(a.err.join()).toContain("uso: hx pause <runId>");
  expect(await runsAdminCommand("runs", ["ls"], ".", { home }, a.io)).toBe(2);
  expect(a.err.join()).toContain("uso: hx runs rm <runId>");
  expect(await runsAdminCommand("continue", ["../../etc"], ".", { home }, a.io)).toBe(2);
  expect(a.err.join()).toContain("runId inválido");
  const b = io();
  expect(
    await runsAdminCommand("pause", ["20261008T000000-abcdef"], tmp("hx-ra-p-"), { home }, b.io),
  ).toBe(1);
  expect(b.err.join()).toContain("não está rodando");
});

test("hx runs rm acha o run pelo registro central quando ele não está na raiz dada", async () => {
  const home = tmp("hx-ra-home-");
  const project = tmp("hx-ra-proj-");
  const id = "20261008T000000-ddeeff";
  const runDir = join(project, ".ai", "runs", id);
  mkdirSync(runDir, { recursive: true });
  writeFileSync(join(runDir, "report.json"), "{}");
  mkdirSync(join(home, "runs"), { recursive: true });
  writeFileSync(
    runIndexPath(home),
    `${JSON.stringify({ v: 1, event: "start", runId: id, projectRoot: project, runDir, mode: "agentic", task: "t", startedAt: "x" })}\n`,
  );
  const a = io();
  expect(await runsAdminCommand("runs", ["rm", id], tmp("hx-ra-outra-"), { home }, a.io)).toBe(0);
  expect(a.out.join()).toContain("apagado");
  expect(existsSync(runDir)).toBe(false);
  expect(readFileSync(runIndexPath(home), "utf8")).toContain('"event":"deleted"');
});

test("hx observatorio do checkout abre a TUI (bun run tui em observatorio/) com o build do checkout; sem a pasta, explica", async () => {
  const calls: { argv: string[]; cwd: string; env?: Record<string, string> }[] = [];
  const quiet = io();
  const code = await observatorioCommand(HX_ROOT, {
    bun: "bun",
    io: quiet.io,
    build: { version: "0.4.2", commit: "abc1234" },
    spawn: async (argv, cwd, env) => {
      calls.push({ argv, cwd, ...(env ? { env } : {}) });
      return 0;
    },
  });
  expect(code).toBe(0);
  expect(calls).toEqual([
    {
      argv: ["bun", "run", "tui"],
      cwd: join(HX_ROOT, "observatorio"),
      env: { HX_OBSERVATORIO_BUILD: "0.4.2+abc1234" },
    },
  ]);
  expect(quiet.err).toEqual([]);

  // sem build injetado: versão do package.json da raiz mais o commit
  const pkg = JSON.parse(readFileSync(join(HX_ROOT, "package.json"), "utf8")) as {
    version: string;
  };
  const real: (Record<string, string> | undefined)[] = [];
  await observatorioCommand(HX_ROOT, {
    io: quiet.io,
    spawn: async (_argv, _cwd, env) => {
      real.push(env);
      return 0;
    },
  });
  expect(real[0]?.HX_OBSERVATORIO_BUILD?.startsWith(`${pkg.version}+`)).toBe(true);

  const a = io();
  // binário compilado: a raiz embutida (`/$bunfs/...`) não tem observatorio/
  expect(await observatorioCommand("/$bunfs/root", { io: a.io, embedded: async () => null })).toBe(
    2,
  );
  expect(a.err.join()).toBe(OBSERVATORIO_SEM_FONTE);
  expect(OBSERVATORIO_SEM_FONTE).toContain("bun src/cli.ts observatorio");
});

test("hx observatorio no binário extrai a TUI embutida uma vez e a abre apontando para o próprio hx", async () => {
  const home = tmp("hx-obs-home-");
  const calls: { argv: string[]; cwd: string; env?: Record<string, string> }[] = [];
  let reads = 0;
  const deps = {
    home,
    exe: "/usr/local/bin/hx",
    embedded: async () => ({
      hash: "abc123",
      name: "observatorio-tui",
      read: async () => {
        reads++;
        return new TextEncoder().encode("#!/bin/sh\n");
      },
    }),
    spawn: async (argv: string[], cwd: string, env?: Record<string, string>) => {
      calls.push({ argv, cwd, ...(env ? { env } : {}) });
      return 0;
    },
  };
  expect(await observatorioCommand("/$bunfs/root", deps)).toBe(0);
  expect(await observatorioCommand("/$bunfs/root", deps)).toBe(0);
  const tui = join(home, "observatorio", "abc123", "observatorio-tui");
  expect(readFileSync(tui, "utf8")).toBe("#!/bin/sh\n");
  if (process.platform !== "win32") expect(statSync(tui).mode & 0o111).not.toBe(0);
  expect(reads).toBe(1);
  // sem observatorio.toml no HX_HOME: a porta padrão
  expect(calls[0]?.argv).toEqual([tui, "--api", "http://127.0.0.1:4317"]);
  expect(calls[0]?.env?.HX_OBSERVATORIO_EXE).toBe("/usr/local/bin/hx");
  // o build do binário vai para a TUI, que troca uma API de outro build achada na porta
  expect(calls[0]?.env?.HX_OBSERVATORIO_BUILD).toBe(
    `${getBuildInfo().version}+${getBuildInfo().commit}`,
  );

  // `port` do observatorio.toml (o mesmo que o `serve` lê) chega à TUI: antes ela ficava na 4317
  writeFileSync(join(home, "observatorio.toml"), "port = 4399\n");
  expect(await observatorioCommand("/$bunfs/root", deps)).toBe(0);
  expect(calls.at(-1)?.argv).toEqual([tui, "--api", "http://127.0.0.1:4399"]);
});

test("hx observatorio serve sobe a API no processo, com a config do HX_HOME e HX_EXE do binário", async () => {
  const home = tmp("hx-obs-serve-");
  writeFileSync(join(home, "observatorio.toml"), "port = 4999\n");
  const started: { port: number; build: { version: string; commit: string } }[] = [];
  const env: Record<string, string | undefined> = {};
  const a = io();
  const code = await observatorioServe([], {
    home,
    exe: "/usr/local/bin/hx",
    env,
    io: a.io,
    build: { version: "0.4.2", commit: "abc1234" },
    start: (config, d) => {
      started.push({ port: config.port, build: d.build });
      return { port: config.port };
    },
    wait: async () => {},
  });
  expect(code).toBe(0);
  expect(started).toEqual([{ port: 4999, build: { version: "0.4.2", commit: "abc1234" } }]);
  expect(env.HX_EXE).toBe("/usr/local/bin/hx");
  expect(a.out.join()).toContain("http://localhost:4999");
});

test("a CLI despacha pause/continue/runs (processo real)", () => {
  const p = Bun.spawnSync(
    [
      process.execPath,
      join(HX_ROOT, "src", "cli.ts"),
      "continue",
      "20261008T000000-abcdef",
      "--root",
      tmp("hx-ra-cli-"),
    ],
    { stdout: "pipe", stderr: "pipe", env: { ...process.env, HX_HOME: tmp("hx-ra-cli-home-") } },
  );
  expect(p.exitCode).toBe(1);
  expect(p.stderr.toString()).toContain("não está pausado");
});

test("hx projects rm|show: uso sai com 2; rm esquece (--runs apaga os runs) e show traz de volta", async () => {
  const home = tmp("hx-pr-home-");
  const project = tmp("hx-pr-proj-");
  const id = "20261008T000000-aabbcc";
  const runDir = join(project, ".ai", "runs", id);
  mkdirSync(runDir, { recursive: true });
  writeFileSync(join(runDir, "report.json"), "{}");
  writeFileSync(join(project, "codigo.ts"), "x");
  mkdirSync(join(home, "runs"), { recursive: true });
  writeFileSync(
    runIndexPath(home),
    `${JSON.stringify({ v: 1, event: "start", runId: id, projectRoot: project, runDir, mode: "agentic", task: "t", startedAt: "x" })}\n`,
  );
  const u = io();
  expect(await projectsAdminCommand([], { home }, u.io)).toBe(2);
  expect(await projectsAdminCommand(["rm"], { home }, u.io)).toBe(2);
  expect(await projectsAdminCommand(["ls", project], { home }, u.io)).toBe(2);
  expect(u.err.join()).toContain("uso: hx projects rm <raiz> [--runs] [--force]");

  const a = io();
  expect(await projectsAdminCommand(["rm", project], { home }, a.io)).toBe(0);
  expect(a.out.join()).toContain("esquecido");
  expect(existsSync(runDir)).toBe(true);
  expect(readRunIndex(home)).toEqual([]);
  expect(readHidden(home).map((h) => h.root)).toEqual([project]);

  const b = io();
  expect(await projectsAdminCommand(["show", project], { home }, b.io)).toBe(0);
  expect(readRunIndex(home).map((r) => r.runId)).toEqual([id]);
  expect(readHidden(home)).toEqual([]);

  const c = io();
  expect(await projectsAdminCommand(["rm", "--runs", project], { home }, c.io)).toBe(0);
  expect(c.out.join()).toContain("1 run apagado");
  expect(existsSync(runDir)).toBe(false);
  expect(readFileSync(join(project, "codigo.ts"), "utf8")).toBe("x");
});
