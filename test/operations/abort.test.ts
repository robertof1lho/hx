// SPEC-0013 Q20: `Operations.run` aceita sinal; abortar mata o grupo.
import { expect, test } from "bun:test";
import { ContainerOperations } from "../../src/operations/container.ts";
import { JailOperations } from "../../src/operations/jail.ts";
import { runShell } from "../../src/operations/local.ts";
import { SSHOperations } from "../../src/operations/ssh.ts";
import { esperarProcesso, esperarSemProcesso, sleepUnico } from "../proc-util.ts";

// ADR-0027 / SPEC-0014 W6: process groups and pgrep are POSIX-only (the kill-the-group checks use them).
const hasShell = process.platform !== "win32" && !!(Bun.which("bash") ?? Bun.which("sh"));

test.skipIf(!hasShell)(
  "Q20.1: sinal abortado mata o grupo local em ≤ 2 s e marca aborted",
  async () => {
    const ac = new AbortController();
    const dorme = sleepUnico(37); // argv único: sem colisão com outras execuções da suíte
    const run = runShell(`${dorme} | cat`, process.cwd(), 60, ac.signal);
    // aborta só com o filho de pé (sem depender de um setTimeout fixo sob carga)
    expect(await esperarProcesso(dorme)).toBe(true);
    const t0 = performance.now();
    ac.abort();
    const r = await run;
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(r.aborted).toBe(true);
    expect(await esperarSemProcesso(dorme)).toBe(true);
  },
  15_000,
);

test.skipIf(!hasShell)("Q20.1: sinal já abortado não inicia o comando", async () => {
  const ac = new AbortController();
  ac.abort();
  const r = await runShell("echo nao-rodou", process.cwd(), 5, ac.signal);
  expect(r.aborted).toBe(true);
  expect(r.stdout).toBe("");
});

// Backends remotos: sinal já abortado devolve sem abrir processo (sem órfãos).
test("Q20.1: ssh/container/jail respeitam sinal já abortado", async () => {
  const ac = new AbortController();
  ac.abort();
  for (const ops of [
    new SSHOperations("/r", "host-inexistente", []),
    new ContainerOperations("/r", "c-inexistente"),
    new JailOperations("/r"),
  ]) {
    const r = await ops.run("sleep 60", 60, ac.signal);
    expect(r.aborted).toBe(true);
  }
});
