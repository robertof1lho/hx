import { expect, test } from "bun:test";
import { runShell } from "../../src/operations/local.ts";
import { esperarSemProcesso, sleepUnico } from "../proc-util.ts";

const hasShell = !!(Bun.which("bash") ?? Bun.which("sh"));

test.skipIf(!hasShell)(
  "Q05.1/Q05.2: timeout mata o grupo — retorna em < 2 s e não deixa sleep órfão",
  async () => {
    // argv único: outra execução da suíte em paralelo não colide com o pgrep
    const dorme = sleepUnico(31);
    const t0 = performance.now();
    const r = await runShell(`${dorme} | cat`, process.cwd(), 1);
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(r.timedOut).toBe(true);
    // a morte do grupo é assíncrona: espera por condição (teto 5 s), não por sleep fixo
    expect(await esperarSemProcesso(dorme)).toBe(true);
  },
  15_000,
);
