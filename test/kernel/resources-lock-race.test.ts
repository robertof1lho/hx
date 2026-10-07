// SPEC-0014 R8: dois processos disputando uma trava velha — exatamente um vence, e nenhum
// apaga a trava nova do outro (antes: "apaga e recria", e o 2º apagava a trava do 1º).
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { acquireRunLock } from "../../src/kernel/resources.ts";

const info = { command: "run", root: "/proj" };
const dir = () => mkdtempSync(join(tmpdir(), "hx-r8-lock-"));
const holderOf = (path: string) => JSON.parse(readFileSync(path, "utf8")) as { token: string };

describe("SPEC-0014 R8 trava sem corrida", () => {
  test("A vê a trava velha, B a toma antes: A recusa e a trava de B fica intacta", () => {
    const path = join(dir(), "hx-run.lock");
    writeFileSync(path, JSON.stringify({ pid: 999_991, token: "velho" }));
    let b: ReturnType<typeof acquireRunLock> | undefined;
    // O `alive` de A é consultado depois de A ler a trava velha: é ali que B entra inteiro.
    const a = acquireRunLock(path, info, {
      pid: 1001,
      token: "A",
      alive: (pid) => {
        if (pid === 999_991) {
          b ??= acquireRunLock(path, info, { pid: 1002, token: "B", alive: () => false });
          return false;
        }
        return pid === 1002; // B está vivo
      },
    });
    expect(b?.ok).toBe(true);
    expect(a.ok).toBe(false);
    if (!a.ok) expect(a.message).toContain("pid 1002");
    expect(holderOf(path).token).toBe("B");
    expect(existsSync(`${path}.takeover`)).toBe(false);
  });

  test("mutex de tomada deixado por um dono morto é recuperado", () => {
    const path = join(dir(), "hx-run.lock");
    writeFileSync(path, JSON.stringify({ pid: 999_991, token: "velho" }));
    writeFileSync(`${path}.takeover`, JSON.stringify({ pid: 999_992, token: "morto" }));
    const old = new Date(Date.now() - 60_000);
    utimesSync(`${path}.takeover`, old, old);
    const got = acquireRunLock(path, info, { pid: 1003, token: "C", alive: () => false });
    expect(got.ok).toBe(true);
    expect(holderOf(path).token).toBe("C");
  });

  test("processos reais disputando a mesma trava velha: exatamente um vence", async () => {
    const resources = resolve(import.meta.dir, "../../src/kernel/resources.ts");
    const script = join(dir(), "contender.ts");
    writeFileSync(
      script,
      `import { acquireRunLock } from ${JSON.stringify(resources)};
const startAt = Number(process.env.START_AT);
while (Date.now() < startAt) {}
const r = acquireRunLock(process.env.LOCK_PATH!, { command: "run", root: "/proj" });
console.log(JSON.stringify(r.ok ? { ok: true, token: r.lock.token } : { ok: false }));
// vivo até todos decidirem: um vencedor que saísse viraria "trava velha" para os atrasados
await Bun.sleep(Math.max(0, Number(process.env.STOP_AT) - Date.now()));
`,
    );
    // pid garantidamente morto: um processo que já terminou
    const dead = Bun.spawn(["true"]);
    await dead.exited;
    for (let round = 0; round < 3; round++) {
      const path = join(dir(), "hx-run.lock");
      writeFileSync(path, JSON.stringify({ pid: dead.pid, token: "velho", command: "run" }));
      const t0 = Date.now();
      const startAt = String(t0 + 700);
      const stopAt = String(t0 + 2200);
      const procs = Array.from({ length: 6 }, () =>
        Bun.spawn([process.execPath, script], {
          env: { ...process.env, LOCK_PATH: path, START_AT: startAt, STOP_AT: stopAt },
          stdout: "pipe",
          stderr: "pipe",
        }),
      );
      const outs = await Promise.all(
        procs.map(async (p) => {
          const text = await new Response(p.stdout).text();
          await p.exited;
          return JSON.parse(text.trim()) as { ok: boolean; token?: string };
        }),
      );
      const winners = outs.filter((o) => o.ok);
      expect(winners.length).toBe(1);
      // a trava no disco é a do vencedor: ninguém a apagou nem a sobrescreveu depois
      expect(holderOf(path).token).toBe(winners[0]?.token as string);
    }
  }, 30_000);
});
