import { expect, test } from "bun:test";
import { runShell } from "../../src/operations/local.ts";

const hasShell = !!(Bun.which("bash") ?? Bun.which("sh"));

test.skipIf(!hasShell)(
  "Q05.1/Q05.2: timeout mata o grupo — retorna em < 2 s e não deixa sleep órfão",
  async () => {
    const t0 = performance.now();
    const r = await runShell("sleep 31 | cat", process.cwd(), 1);
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(r.timedOut).toBe(true);
    await Bun.sleep(100);
    const p = Bun.spawnSync(["pgrep", "-f", "sleep 31"]);
    expect(p.stdout.toString().trim()).toBe("");
  },
  10_000,
);
