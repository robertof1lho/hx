// ADR-0039 (emenda 2026-10-09): o run lançado pelo `hx_start` é um processo destacado e governado
// (`hx run --run-id`): ele mesmo grava o `process.json`, então pausar, continuar e apagar usam o
// caminho de sempre. Aqui o processo é real e usa o Orchestrator real.
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readProcessInfo } from "../../src/kernel/pause.ts";
import { type LaunchSpec, RunControl } from "../../src/mcp/control.ts";

const CHILD = join(import.meta.dir, "..", "fixtures", "mcp", "governed-run.ts");
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const count = (dir: string): number => {
  try {
    return Number(readFileSync(join(dir, "work", "c"), "utf8").trim() || 0);
  } catch {
    return 0;
  }
};
async function until(fn: () => boolean, ms = 8000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await Bun.sleep(25);
  }
  return fn();
}

test.skipIf(!existsSync("/proc/self/stat"))(
  "C1: run destacado e governado grava o próprio process.json; hx_pause congela a contagem e hx_continue a retoma",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "hx-gov-proj-"));
    const home = mkdtempSync(join(tmpdir(), "hx-gov-home-"));
    dirs.push(dir, home);
    Bun.spawnSync(["git", "init", "-q"], { cwd: dir });
    writeFileSync(join(dir, "config.toml"), '[operations]\nbackend = "local"\n');
    const ctl = new RunControl({
      command: (s: LaunchSpec) => [process.execPath, CHILD, "--run-id", s.runId],
      env: { ...process.env, HX_HOME: home, FAKE_RUN_MS: "20000" } as Record<string, string>,
      admin: { home, stopWaitMs: 8000 },
    });
    const r = await ctl.start({ project_dir: dir, task: "contagem" });
    if (!r.ok) throw new Error(r.error);
    const ref = { run_id: r.runId, project_dir: dir };
    expect(await until(() => count(dir) > 2)).toBe(true);

    // O próprio run gravou pid e starttime (não é cooperativo: tem processo só dele).
    const info = readProcessInfo(r.runDir);
    expect(info?.pid).toBe(r.pid);
    expect(info?.procStart).toMatch(/^\d+$/);
    expect(info?.cooperative).toBeUndefined();

    expect(ctl.pause(ref)).toMatchObject({ ok: true, state: "paused" });
    await Bun.sleep(200);
    const a = count(dir);
    await Bun.sleep(400);
    expect(count(dir)).toBe(a);
    expect(ctl.status(ref)).toMatchObject({ state: "paused", paused: true, pausing: false });

    expect(ctl.resume(ref).ok).toBe(true);
    expect(await until(() => count(dir) > a + 2)).toBe(true);
    expect(ctl.status(ref).state).toBe("running");

    expect((await ctl.deleteRun(ref, false)).ok).toBe(false);
    expect((await ctl.deleteRun(ref, true)).ok).toBe(true);
    expect(existsSync(r.runDir)).toBe(false);
  },
  40_000,
);
