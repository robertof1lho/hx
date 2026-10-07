// SPEC-0013 Q49.8/Q49.9 pela CLI: `hx memory sessions` lista os registros; `hx memory prune`
// mostra antes o que sairia e só apaga com `--yes` (requisito do operador de 2026-10-05).
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { memoryCommand } from "../../src/cli-commands/memory.ts";
import { loadConfig } from "../../src/config/index.ts";
import type { MemoryClient } from "../../src/memory/client.ts";
import { SESSION_RECORDS_FILE, type SessionRecord } from "../../src/memory/exporter.ts";

const CLI = join(import.meta.dir, "..", "..", "src", "cli.ts");
const BUN = process.execPath;

async function config(memoryToml: string) {
  const d = mkdtempSync(join(tmpdir(), "hx-q49-cli-"));
  writeFileSync(join(d, "config.toml"), `[models]\nmain = "m"\n${memoryToml}`);
  return { dir: d, cfg: await loadConfig(d) };
}

const ATIVA = '[memory]\nenabled = true\nproject = "hx"\nurl = "http://127.0.0.1:9"\n';

function sweepClient(preview: Record<string, unknown>) {
  const sweeps: boolean[] = [];
  const client: MemoryClient = {
    async observe() {},
    async search() {
      return [];
    },
    async handoffCreate() {
      return { id: "" };
    },
    async handoffClaim() {
      return null;
    },
    async handoffList() {
      return [];
    },
    async writePage() {},
    async forgetSweep(args) {
      sweeps.push(args.dryRun);
      return args.dryRun ? preview : { ...preview, dry_run: false };
    },
  };
  return { client, sweeps };
}

const CANDIDATOS = {
  dry_run: true,
  evicted: ["sessions/antiga.md"],
  expired: [],
  compacted: [],
  merged: [],
  hard_deleted: 0,
  observations_prunable: 120,
};

test("Q49.9 prune sem --yes só mostra o que sairia e não apaga nada", async () => {
  const { cfg } = await config(ATIVA);
  const { client, sweeps } = sweepClient(CANDIDATOS);
  const lines: string[] = [];
  const code = await memoryCommand(["prune"], cfg, { client, out: (l) => lines.push(l) });
  expect(code).toBe(0);
  expect(sweeps).toEqual([true]);
  const text = lines.join("\n");
  expect(text).toContain("sessions/antiga.md");
  expect(text).toContain("120");
  expect(text).toMatch(/nada foi apagado.*--yes/);
});

test("Q49.9 prune --yes mostra primeiro e só então apaga", async () => {
  const { cfg } = await config(ATIVA);
  const { client, sweeps } = sweepClient(CANDIDATOS);
  const lines: string[] = [];
  expect(await memoryCommand(["prune", "--yes"], cfg, { client, out: (l) => lines.push(l) })).toBe(
    0,
  );
  expect(sweeps).toEqual([true, false]);
  expect(lines.findIndex((l) => l.includes("sessions/antiga.md"))).toBeLessThan(
    lines.indexOf("removido:"),
  );
});

test("Q49.9 prune --yes sem nada a remover não chama a varredura real", async () => {
  const { cfg } = await config(ATIVA);
  const { client, sweeps } = sweepClient({ dry_run: true, evicted: [], hard_deleted: 0 });
  await memoryCommand(["prune", "--yes"], cfg, { client, out: () => undefined });
  expect(sweeps).toEqual([true]);
});

test("Q49.9 prune recusa sem [memory] ativa (enabled + project explícito)", async () => {
  const { cfg } = await config('[memory]\nenabled = true\nurl = "http://127.0.0.1:9"\n');
  const { client, sweeps } = sweepClient(CANDIDATOS);
  const code = await memoryCommand(["prune", "--yes"], cfg, {
    client,
    out: () => undefined,
    err: () => undefined,
  });
  expect(code).toBe(2);
  expect(sweeps).toEqual([]);
});

test("Q49.8 hx memory sessions lista o registro das sessões encerradas (texto e --json)", async () => {
  const { dir, cfg } = await config(ATIVA);
  const record: SessionRecord = {
    runId: "20261005T120000-abc",
    session: "s",
    project: "hx",
    title: "Corrigir o parser",
    outcome: "completed",
    startedAt: "2026-10-05T12:00:00.000Z",
    endedAt: "2026-10-05T12:10:00.000Z",
    costUsd: 0.5,
    files: ["src/config/index.ts"],
    report: "/x/report.json",
    handoff: "h1",
  };
  mkdirSync(cfg.runsDir, { recursive: true });
  writeFileSync(join(cfg.runsDir, SESSION_RECORDS_FILE), `${JSON.stringify(record)}\n`);

  const p = Bun.spawn([BUN, "run", CLI, "memory", "sessions", "--root", dir], { stdout: "pipe" });
  expect(await p.exited).toBe(0);
  const text = await new Response(p.stdout).text();
  expect(text).toContain("20261005T120000-abc");
  expect(text).toContain("completed");
  expect(text).toContain("handoff aceito");
  expect(text).toContain("Corrigir o parser");

  const lines: string[] = [];
  await memoryCommand(["sessions", "--json"], cfg, { out: (l) => lines.push(l) });
  expect(JSON.parse(lines.join("\n"))).toEqual([record]);
});
