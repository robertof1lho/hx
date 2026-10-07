import { expect, test } from "bun:test";
import { esperar, esperarProcesso, esperarSemProcesso, pids, sleepUnico } from "./proc-util.ts";

// ADR-0027 / SPEC-0014 W6: process groups and pgrep are POSIX-only (the kill-the-group checks use them).
const hasPgrep =
  process.platform !== "win32" && Bun.which("pgrep") !== null && Bun.which("sleep") !== null;

test("proc-util: sleepUnico nunca repete o argv entre chamadas", () => {
  const todos = new Set(Array.from({ length: 50 }, () => sleepUnico(31)));
  expect(todos.size).toBe(50);
  for (const c of todos) expect(c).toMatch(/^sleep 31\.\d+$/);
});

test("proc-util: esperar devolve true assim que a condição vale e false no teto", async () => {
  let n = 0;
  expect(await esperar(() => ++n >= 3, 1000, 5)).toBe(true);
  expect(n).toBe(3);
  expect(await esperar(() => false, 60, 5)).toBe(false);
});

test.skipIf(!hasPgrep)(
  "proc-util: pids enxerga só o argv exato (sem colidir com outro marcador)",
  async () => {
    const a = sleepUnico(34);
    const b = sleepUnico(34);
    const pa = Bun.spawn(a.split(" "), { stdout: "ignore" });
    try {
      expect(await esperarProcesso(a)).toBe(true);
      expect(pids(a)).toEqual([pa.pid]);
      expect(pids(b)).toEqual([]);
    } finally {
      pa.kill("SIGKILL");
    }
    await pa.exited;
    expect(await esperarSemProcesso(a)).toBe(true);
  },
);
