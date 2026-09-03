// paridade: reference/tests/test_events_subscribers.py
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventLog } from "../../src/kernel/events.ts";

function tmp(): string {
  return mkdtempSync(join(tmpdir(), "hx-"));
}

test("todo registro carrega runId e kind", () => {
  const dir = join(tmp(), "20260902T000000-abc123");
  const seen: Record<string, unknown>[] = [];
  const log = new EventLog(dir, { echo: false, subscribers: [(r) => seen.push(r)] });
  log.emit("llm_call", { agent: "main", iteration: 1 });
  expect(seen[0]?.runId).toBe("20260902T000000-abc123");
  expect(seen[0]?.kind).toBe("llm_call");
  expect(seen[0]?.agent).toBe("main");
  expect(log.runId).toBe("20260902T000000-abc123");
});

test("emit escreve uma linha JSON em events.jsonl", () => {
  const dir = tmp();
  const log = new EventLog(dir, { echo: false });
  log.emit("run_start", { task: "x" });
  log.emit("run_end", { outcome: "completed" });
  const lines = readFileSync(join(dir, "events.jsonl"), "utf8").trim().split("\n");
  expect(lines.length).toBe(2);
  expect(JSON.parse(lines[0]!).kind).toBe("run_start");
});

test("excecao de subscriber vai a stderr e nao propaga", () => {
  const dir = tmp();
  const log = new EventLog(dir, {
    echo: false,
    subscribers: [
      () => {
        throw new Error("boom");
      },
    ],
  });
  expect(() => log.emit("teste", { x: 1 })).not.toThrow();
  expect(readFileSync(join(dir, "events.jsonl"), "utf8").trim().length).toBeGreaterThan(0);
});
