// Trilha S1: os handlers de SIGINT/SIGTERM do `hx run`/`hx resume` headless são removidos
// ao fim — no caminho normal e quando o corpo rejeita (ex.: flush do exporter falha).
import { expect, test } from "bun:test";
import { withInterruptTrap } from "../../src/cli-commands/interrupt.ts";

const counts = () => [process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")];
const target = { interrupt: (_sig: string) => {} };

test("S1.4: handlers instalados durante o corpo e removidos ao fim", async () => {
  const before = counts();
  const during = await withInterruptTrap(target, async (trap) => {
    expect(trap.exitCode(0)).toBe(0);
    return counts();
  });
  expect(during).toEqual([(before[0] ?? 0) + 1, (before[1] ?? 0) + 1]);
  expect(counts()).toEqual(before);
});

test("S1.4: corpo que rejeita não vaza handlers", async () => {
  const before = counts();
  await expect(
    withInterruptTrap(target, async () => {
      throw new Error("flush do exporter falhou");
    }),
  ).rejects.toThrow("flush do exporter falhou");
  expect(counts()).toEqual(before);
});
