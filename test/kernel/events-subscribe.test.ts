import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventLog } from "../../src/kernel/events.ts";

test("C1: EventLog.subscribe entrega eventos posteriores e o unsubscribe para de entregar", () => {
  const log = new EventLog(join(mkdtempSync(join(tmpdir(), "hx-ev-")), "r"), { echo: false });
  log.emit("antes");
  const seen: string[] = [];
  const off = log.subscribe((rec) => seen.push(String(rec.kind)));
  log.emit("durante");
  off();
  log.emit("depois");
  off(); // idempotente
  expect(seen).toEqual(["durante"]);
});
