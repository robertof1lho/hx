import { afterAll, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readTimeline } from "../src/sources/timeline.ts";

const FIX = join(import.meta.dir, "fixtures", "runs-reais");
const tmp = mkdtempSync(join(tmpdir(), "obs-tl-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function runDirWith(name: string, lines: unknown[]): string {
  const dir = join(tmp, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "events.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return dir;
}

function fromFixture(name: string, file: string): string {
  const dir = join(tmp, name);
  mkdirSync(dir, { recursive: true });
  copyFileSync(file, join(dir, "events.jsonl"));
  return dir;
}

describe("readTimeline: campos estruturados", () => {
  test("run agêntico real: delegate_done traz target/ok/reason e llm_call traz modelo, tokens e usd", () => {
    const tl = readTimeline(fromFixture("agentico", join(FIX, "agentico", "events.jsonl")));
    const done = tl.filter((e) => e.kind === "delegate_done");
    expect(done.length).toBe(8);
    expect(done[0]).toMatchObject({ agent: "implementer", target: "implementer", ok: true, reason: "completed" });
    expect(done[1]?.target).toBe("reviewer");
    const llm = tl.find((e) => e.kind === "llm_call");
    expect(llm).toMatchObject({ model: "claude-opus-5-5", inTokens: 9509, outTokens: 204, usd: 0.005989 });
    // run antigo: sem cachedTokens/durationMs/requestedModel → chaves ausentes
    expect("cachedTokens" in (llm ?? {})).toBe(false);
    expect("durationMs" in (llm ?? {})).toBe(false);
    expect("requestedModel" in (llm ?? {})).toBe(false);
    const start = tl.find((e) => e.kind === "agent_start");
    expect(start?.model).toBe("claude-opus-5-5");
    expect("tool" in (start ?? {})).toBe(false);
  });

  test("run real: phase_done traz phase e ok; tool_call traz tool e isError booleano", () => {
    const tl = readTimeline(fromFixture("real", join(FIX, ".ai", "runs", "20261004T230900-ad4f55", "events.jsonl")));
    const phase = tl.find((e) => e.kind === "phase_done");
    expect(typeof phase?.phase).toBe("string");
    expect(typeof phase?.ok).toBe("boolean");
    const tools = tl.filter((e) => e.kind === "tool_call");
    expect(tools.length).toBeGreaterThan(0);
    for (const t of tools) {
      expect(typeof t.tool).toBe("string");
      expect(typeof t.isError).toBe("boolean");
    }
    // isError nunca aparece fora de tool_call
    for (const e of tl.filter((x) => x.kind !== "tool_call")) expect("isError" in e).toBe(false);
  });

  test("tool_call: ERROR: e BLOCKED: no início do result → isError true; senão false", () => {
    const ts = "2026-10-04T10:00:00Z";
    const dir = runDirWith("tools", [
      { seq: 1, ts, kind: "tool_call", tool: "run_command", result: "ERROR: boom" },
      { seq: 2, ts, kind: "tool_call", tool: "run_command", result: "BLOCKED: needs authorization" },
      { seq: 3, ts, kind: "tool_call", tool: "read_file", result: "ok mas contém ERROR: no meio" },
      { seq: 4, ts, kind: "tool_call", tool: "grep" },
    ]);
    const tl = readTimeline(dir);
    expect(tl.map((e) => e.isError)).toEqual([true, true, false, undefined]);
    expect("isError" in (tl[3] ?? {})).toBe(false);
  });

  test("llm_call novo: cachedTokens, durationMs e requestedModel; tipos errados são ignorados", () => {
    const ts = "2026-10-04T10:00:00Z";
    const dir = runDirWith("llm", [
      { seq: 1, ts, kind: "llm_call", agent: "main", model: "m", requestedModel: "r", inTokens: 10, outTokens: 2, cachedTokens: 5, usd: 0.1, durationMs: 1200 },
      { seq: 2, ts, kind: "llm_call", model: 7, inTokens: "10", usd: null, durationMs: "x" },
    ]);
    const [a, b] = readTimeline(dir);
    expect(a).toMatchObject({ model: "m", requestedModel: "r", inTokens: 10, outTokens: 2, cachedTokens: 5, usd: 0.1, durationMs: 1200 });
    expect(Object.keys(b ?? {}).sort()).toEqual(["detail", "kind", "seq", "ts"]);
  });

  test("llm_call com effort (hx ADR-0042): campo estruturado e effort= no detail; sem ele, nada", () => {
    const ts = "2026-10-04T10:00:00Z";
    const dir = runDirWith("effort", [
      { seq: 1, ts, kind: "llm_call", model: "m", inTokens: 1, outTokens: 1, usd: 0, effort: "high" },
      { seq: 2, ts, kind: "llm_call", model: "m", inTokens: 1, outTokens: 1, usd: 0, effort: null },
    ]);
    const [a, b] = readTimeline(dir);
    expect(a?.effort).toBe("high");
    expect(a?.detail).toContain("effort=high");
    expect("effort" in (b ?? {})).toBe(false);
    expect(b?.detail).not.toContain("effort");
  });

  test("model_fallback: fromModel/toModel a partir de from/to; delegate traz target", () => {
    const ts = "2026-10-04T10:00:00Z";
    const dir = runDirWith("fb", [
      { seq: 1, ts, kind: "model_fallback", from: "a", to: "m2" },
      { seq: 2, ts, kind: "delegate", agent: "implementer", task: "x" },
      { seq: 3, ts, kind: "run_start", task: "t" },
    ]);
    const tl = readTimeline(dir);
    expect(tl[0]).toMatchObject({ fromModel: "a", toModel: "m2" });
    expect(tl[1]).toMatchObject({ target: "implementer", agent: "implementer" });
    expect(Object.keys(tl[2] ?? {}).sort()).toEqual(["detail", "kind", "seq", "ts"]);
  });

  test("JSON serializado não contém chaves com undefined", () => {
    const tl = readTimeline(fromFixture("agentico2", join(FIX, "agentico", "events.jsonl")));
    for (const e of tl) for (const v of Object.values(e)) expect(v).not.toBeUndefined();
  });
});
