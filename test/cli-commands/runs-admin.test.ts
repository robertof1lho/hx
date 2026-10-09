// `hx pause|continue|runs rm` (argv, pasta do run, código de saída) e `hx observatorio`.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  OBSERVATORIO_SEM_FONTE,
  observatorioCommand,
  runsAdminCommand,
} from "../../src/cli-commands/runs-admin.ts";
import { runIndexPath } from "../../src/observability/run-index.ts";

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

test("hx observatorio do checkout abre a TUI (bun run tui em observatorio/); sem a pasta, explica", async () => {
  const calls: { argv: string[]; cwd: string }[] = [];
  const quiet = io();
  const code = await observatorioCommand(HX_ROOT, {
    bun: "bun",
    io: quiet.io,
    portBusy: async () => false,
    spawn: async (argv, cwd) => {
      calls.push({ argv, cwd });
      return 0;
    },
  });
  expect(code).toBe(0);
  expect(calls).toEqual([{ argv: ["bun", "run", "tui"], cwd: join(HX_ROOT, "observatorio") }]);
  expect(quiet.err).toEqual([]);

  // porta ocupada: uma linha de aviso e segue
  const busy = io();
  const ports: number[] = [];
  expect(
    await observatorioCommand(HX_ROOT, {
      io: busy.io,
      portBusy: async (p) => {
        ports.push(p);
        return true;
      },
      spawn: async () => 0,
    }),
  ).toBe(0);
  expect(ports).toEqual([4317]);
  expect(busy.err.length).toBe(1);
  expect(busy.err[0]).toContain("porta 4317 já está em uso");

  const a = io();
  // binário compilado: a raiz embutida (`/$bunfs/...`) não tem observatorio/
  expect(await observatorioCommand("/$bunfs/root", { io: a.io })).toBe(2);
  expect(a.err.join()).toBe(OBSERVATORIO_SEM_FONTE);
  expect(OBSERVATORIO_SEM_FONTE).toContain("bun src/cli.ts observatorio");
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
