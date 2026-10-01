import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import {
  RESTORE_SEQUENCE,
  type TerminalProcess,
  installTerminalRestore,
  settleInFlight,
} from "../../src/tui/terminal.ts";

class FakeProc extends EventEmitter implements TerminalProcess {
  codes: number[] = [];
  exit(code?: number): void {
    this.codes.push(code ?? 0);
  }
}

function setup() {
  const proc = new FakeProc();
  const writes: string[] = [];
  const uninstall = installTerminalRestore(
    (s) => writes.push(s),
    proc,
    () => {},
  );
  return { proc, writes, uninstall };
}

test("U2b: exit/SIGINT/SIGTERM/exceção não tratada restauram SGR e alt-screen", () => {
  expect(RESTORE_SEQUENCE).toContain("\u001b[?1000l");
  expect(RESTORE_SEQUENCE).toContain("\u001b[?1006l");
  expect(RESTORE_SEQUENCE).toContain("\u001b[?1049l");
  const cases: [string, unknown[], number | null][] = [
    ["exit", [0], null],
    ["SIGINT", [], 130],
    ["SIGTERM", [], 143],
    ["uncaughtException", [new Error("boom")], 1],
    ["unhandledRejection", [new Error("boom")], 1],
  ];
  for (const [event, args, code] of cases) {
    const { proc, writes, uninstall } = setup();
    proc.emit(event, ...args);
    expect(writes.filter((w) => w === RESTORE_SEQUENCE).length).toBe(1);
    expect(proc.codes).toEqual(code === null ? [] : [code]);
    uninstall();
  }
});

test("U2b: restauração é idempotente e uninstall solta os handlers", () => {
  const { proc, writes, uninstall } = setup();
  proc.emit("SIGTERM");
  proc.emit("exit", 143);
  expect(writes.filter((w) => w === RESTORE_SEQUENCE).length).toBe(1);
  uninstall();
  for (const ev of ["exit", "SIGINT", "SIGTERM", "uncaughtException", "unhandledRejection"]) {
    expect(proc.listenerCount(ev)).toBe(0);
  }
});

test("U1: settleInFlight aborta e aguarda o turno em voo", async () => {
  let aborted = false;
  let done = false;
  const inFlight = new Promise<void>((resolve) => setTimeout(resolve, 30)).then(() => {
    done = true;
  });
  const out = await settleInFlight(
    inFlight,
    {
      abort: () => {
        aborted = true;
      },
    },
    1_000,
  );
  expect(aborted).toBe(true);
  expect(done).toBe(true);
  expect(out).toBe("settled");
});

test("U1: settleInFlight respeita o teto de tempo", async () => {
  const t0 = Date.now();
  const out = await settleInFlight(new Promise<void>(() => {}), { abort: () => {} }, 40);
  expect(out).toBe("timeout");
  expect(Date.now() - t0).toBeLessThan(500);
  expect(await settleInFlight(null, null, 40)).toBe("idle");
});
