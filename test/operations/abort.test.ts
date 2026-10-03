// SPEC-0013 Q20: `Operations.run` aceita sinal; abortar mata o grupo.
import { expect, test } from "bun:test";
import { ContainerOperations } from "../../src/operations/container.ts";
import { JailOperations } from "../../src/operations/jail.ts";
import { runShell } from "../../src/operations/local.ts";
import { SSHOperations } from "../../src/operations/ssh.ts";

const hasShell = !!(Bun.which("bash") ?? Bun.which("sh"));
const pgrep = (pat: string) => Bun.spawnSync(["pgrep", "-f", pat]).stdout.toString().trim();

test.skipIf(!hasShell)(
  "Q20.1: sinal abortado mata o grupo local em ≤ 2 s e marca aborted",
  async () => {
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 200);
    const t0 = performance.now();
    const r = await runShell("sleep 37 | cat", process.cwd(), 60, ac.signal);
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(r.aborted).toBe(true);
    await Bun.sleep(100);
    expect(pgrep("sleep 37")).toBe("");
  },
  10_000,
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
