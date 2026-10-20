// ADR-0022: `hx memory status` (só leitura) e `hx memory manutencao` (backup, relatório, compact;
// nunca apaga histórico), sobre um banco SQLite temporário e uma CLI do ai-memory falsa.
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type MemorySystem, memoryCommand } from "../../src/cli-commands/memory.ts";
import { loadConfig } from "../../src/config/index.ts";
import {
  type Runner,
  checkConfig,
  postToolHooks,
  readUsage,
  reclaimableMb,
  runMaintenance,
  statusLines,
  timerUnits,
} from "../../src/memory/maintenance.ts";

const NOW = Date.parse("2026-10-20T00:00:00Z");
const DAY_US = 86_400_000_000;

/** Um data-dir do ai-memory com o subconjunto do esquema que o status lê. */
function dataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "hx-aimem-"));
  mkdirSync(join(dir, "db"));
  const db = new Database(join(dir, "db", "memory.sqlite"));
  db.run(
    "create table projects (id integer primary key, workspace_id int, name text, repo_path text, created_at int)",
  );
  db.run(
    "create table observations (id integer primary key, session_id text, workspace_id int, project_id int, kind text, title text, body text, importance int, created_at int, extension text, source_event text)",
  );
  db.run("create table pages (id integer primary key, is_latest int)");
  db.run("create table sessions (id text)");
  db.run("create table handoffs (id integer primary key, state text)");
  db.run("insert into projects (id, name) values (1, 'hx'), (2, 'outro')");
  const us = NOW * 1000;
  const obs = db.prepare(
    "insert into observations (project_id, kind, body, created_at) values (?, ?, ?, ?)",
  );
  for (let i = 0; i < 4; i++) obs.run(1, "post-tool-use", "x".repeat(1000), us - i * DAY_US); // < 7d
  obs.run(1, "pre-tool-use", "x".repeat(10), us - 10 * DAY_US); // 7–30d
  obs.run(2, "user-prompt", "x".repeat(100), us - 40 * DAY_US); // > 30d
  db.run("insert into pages (is_latest) values (1), (0), (0)");
  db.run("insert into sessions (id) values ('a'), ('b')");
  db.run("insert into handoffs (state) values ('open'), ('accepted'), ('expired')");
  db.close();
  return dir;
}

describe("status", () => {
  test("lê volume por tipo, idade e projeto sem escrever no banco", () => {
    const dir = dataDir();
    const u = readUsage(dir, NOW);
    expect(u).not.toBeNull();
    if (!u) return;
    expect(u.observations).toBe(6);
    expect(u.byKind[0]).toEqual({ kind: "post-tool-use", count: 4, bytes: 4000 });
    expect(u.byAge).toEqual({ recent: 4, month: 1, older: 1 });
    expect(u.byProject[0]).toEqual({ name: "hx", count: 5, bytes: 4010 });
    expect([u.pagesLatest, u.pagesAll, u.sessions, u.openHandoffs]).toEqual([1, 3, 2, 1]);
    expect(existsSync(join(dir, "db", "memory.sqlite-wal"))).toBe(false); // somente leitura
  });

  test("sem banco: null", () => {
    expect(readUsage(mkdtempSync(join(tmpdir(), "hx-aimem-vazio-")), NOW)).toBeNull();
  });

  test("config padrão do ai-memory vs ADR-0022", () => {
    const padrao = checkConfig(
      '[decay]\ncold_threshold = 0.20\nhard_delete_after_days = 180\nobservation_retention_days = 0\n[routing]\nmid_session = "follow-cwd"\n',
    );
    expect(padrao.map((c) => c.ok)).toEqual([true, false, false, false]);
    const adr = checkConfig(
      '[decay]\ncold_threshold = 0.0\nhard_delete_after_days = 36500\nobservation_retention_days = 0\n[routing]\nmid_session = "sticky"\n',
    );
    expect(adr.every((c) => c.ok)).toBe(true);
    expect(checkConfig(null)[0]?.ok).toBe(false);
    expect(checkConfig("isto não é [toml")[0]?.text).toContain("não é TOML");
  });

  test("acha o hook PostToolUse do ai-memory, não o PreToolUse nem outros hooks", () => {
    const dir = mkdtempSync(join(tmpdir(), "hx-cc-settings-"));
    const com = join(dir, "com.json");
    const sem = join(dir, "sem.json");
    writeFileSync(
      com,
      JSON.stringify({
        hooks: {
          PostToolUse: [
            { hooks: [{ type: "command", command: "/x/ai-memory hook --event post-tool-use" }] },
          ],
        },
      }),
    );
    writeFileSync(
      sem,
      JSON.stringify({
        hooks: {
          PreToolUse: [
            { hooks: [{ type: "command", command: "/x/ai-memory hook --event pre-tool-use" }] },
          ],
          PostToolUse: [{ hooks: [{ type: "command", command: "/x/outro-hook.sh" }] }],
        },
      }),
    );
    expect(postToolHooks([com, sem, join(dir, "nao-existe.json")])).toEqual([com]);
  });

  test("as linhas dizem o tamanho, o peso de cada tipo e o que corrigir", () => {
    const lines = statusLines({
      dataDir: "/d",
      usage: readUsage(dataDir(), NOW),
      checks: checkConfig("[decay]\ncold_threshold = 0.2\n"),
      postToolHooks: ["/h/.claude/settings.json"],
    }).join("\n");
    expect(lines).toContain("post-tool-use 4 (0,0 MB, 97%)");
    expect(lines).toContain("< 7 dias 4 · 7–30 dias 1 · > 30 dias 1");
    expect(lines).toContain("✗ cold_threshold = 0.2");
    expect(lines).toContain("✗ hook PostToolUse do ai-memory em /h/.claude/settings.json");
  });
});

describe("manutenção", () => {
  function fakeCli(opts: { backupFails?: boolean; reclaim?: string } = {}) {
    const calls: string[][] = [];
    const run: Runner = async (cmd) => {
      calls.push(cmd);
      const sub = cmd[1];
      if (sub === "backup") {
        if (opts.backupFails) return { code: 1, stdout: "", stderr: "disco cheio" };
        const to = cmd[cmd.indexOf("--to") + 1] ?? "";
        writeFileSync(to, "tar");
        return { code: 0, stdout: "", stderr: "" };
      }
      if (sub === "forget-sweep")
        return { code: 0, stdout: "would evict: 0\nobservations prunable: 0\n", stderr: "" };
      if (sub === "status")
        return {
          code: 0,
          stdout: `  storage:      179.0 MiB on disk, ${opts.reclaim ?? "84.0 KiB"} reclaimable (0.0%)\n`,
          stderr: "",
        };
      return { code: 0, stdout: "", stderr: "" };
    };
    return { calls, run };
  }

  test("backup, relatório em dry-run e compact pulado com pouco a recuperar", async () => {
    const hxHome = mkdtempSync(join(tmpdir(), "hx-home-mem-"));
    const cli = fakeCli();
    const r = await runMaintenance({
      bin: "aim",
      dataDir: "/d",
      hxHome,
      run: cli.run,
      now: new Date(NOW),
    });
    expect(r.ok).toBe(true);
    expect(cli.calls.map((c) => c[1])).toEqual(["backup", "forget-sweep", "status"]);
    expect(cli.calls[1]).toContain("--dry-run");
    expect(readdirSync(join(hxHome, "memory", "backups"))).toEqual([
      "ai-memory-20261020-0000.tar.gz",
    ]);
    const report = readdirSync(join(hxHome, "memory", "relatorios"))[0] ?? "";
    expect(readFileSync(join(hxHome, "memory", "relatorios", report), "utf8")).toContain(
      "would evict: 0",
    );
    expect(r.lines.join("\n")).toContain("compact pulado: 0.1 MB recuperáveis (< 200 MB)");
  });

  test("compact só acima do limite, e sempre com --confirm", async () => {
    const hxHome = mkdtempSync(join(tmpdir(), "hx-home-mem-"));
    const cli = fakeCli({ reclaim: "1.5 GiB" });
    await runMaintenance({ bin: "aim", dataDir: "/d", hxHome, run: cli.run, now: new Date(NOW) });
    expect(cli.calls.at(-1)).toEqual(["aim", "compact", "--data-dir", "/d", "--confirm"]);
  });

  test("backup que falha: nada mais roda", async () => {
    const cli = fakeCli({ backupFails: true });
    const r = await runMaintenance({
      bin: "aim",
      dataDir: "/d",
      hxHome: mkdtempSync(join(tmpdir(), "hx-home-mem-")),
      run: cli.run,
    });
    expect(r.ok).toBe(false);
    expect(cli.calls.length).toBe(1);
    expect(r.lines[0]).toContain("disco cheio");
  });

  test("rotação: ficam os N backups mais novos", async () => {
    const hxHome = mkdtempSync(join(tmpdir(), "hx-home-mem-"));
    const cli = fakeCli();
    for (let d = 0; d < 4; d++)
      await runMaintenance({
        bin: "aim",
        dataDir: "/d",
        hxHome,
        run: cli.run,
        keep: 2,
        now: new Date(NOW + d * 86_400_000),
      });
    expect(readdirSync(join(hxHome, "memory", "backups")).sort()).toEqual([
      "ai-memory-20261022-0000.tar.gz",
      "ai-memory-20261023-0000.tar.gz",
    ]);
  });

  test("espaço recuperável em KiB, MiB e GiB", () => {
    expect(reclaimableMb("179.0 MiB on disk, 84.0 KiB reclaimable")).toBeCloseTo(0.082, 2);
    expect(reclaimableMb("x, 300.0 MiB reclaimable")).toBe(300);
    expect(reclaimableMb("x, 1.5 GiB reclaimable")).toBe(1536);
    expect(reclaimableMb("nada")).toBeNull();
  });

  test("timer diário roda `hx memory manutencao`", () => {
    const u = timerUnits(["/opt/hx/bin/hx"]);
    expect(u.service).toContain("ExecStart=/opt/hx/bin/hx memory manutencao");
    expect(u.timer).toContain("OnCalendar=daily");
    expect(u.timer).toContain("Persistent=true");
  });
});

describe("hx memory status | manutencao", () => {
  function system(home: string, run?: Runner): MemorySystem {
    return {
      env: { AI_MEMORY_DATA_DIR: dataDir() },
      homeDir: home,
      hxHome: join(home, ".hx"),
      which: () => null,
      run: run ?? (async () => ({ code: 0, stdout: "", stderr: "" })),
      hx: ["/opt/hx/bin/hx"],
      now: new Date(NOW),
    };
  }

  test("status funciona sem [memory] ligada", async () => {
    const home = mkdtempSync(join(tmpdir(), "hx-mem-home-"));
    const out: string[] = [];
    const cfg = await loadConfig(mkdtempSync(join(tmpdir(), "hx-mem-proj-")));
    expect(
      await memoryCommand(["status"], cfg, { out: (l) => out.push(l), system: system(home) }),
    ).toBe(0);
    expect(out.join("\n")).toContain("observações: 6");
  });

  test("manutencao --instalar escreve as units e diz como ligar", async () => {
    const home = mkdtempSync(join(tmpdir(), "hx-mem-home-"));
    const out: string[] = [];
    const cfg = await loadConfig(mkdtempSync(join(tmpdir(), "hx-mem-proj-")));
    expect(
      await memoryCommand(["manutencao", "--instalar"], cfg, {
        out: (l) => out.push(l),
        system: system(home),
      }),
    ).toBe(0);
    const unit = readFileSync(
      join(home, ".config", "systemd", "user", "hx-memoria.service"),
      "utf8",
    );
    expect(unit).toContain("memory manutencao");
    expect(out.join("\n")).toContain("systemctl --user enable --now hx-memoria.timer");
  });

  test("manutencao sem o ai-memory instalado: erro claro", async () => {
    const home = mkdtempSync(join(tmpdir(), "hx-mem-home-"));
    const err: string[] = [];
    const cfg = await loadConfig(mkdtempSync(join(tmpdir(), "hx-mem-proj-")));
    expect(
      await memoryCommand(["manutencao"], cfg, { err: (l) => err.push(l), system: system(home) }),
    ).toBe(1);
    expect(err[0]).toContain("ai-memory não encontrado");
  });
});
