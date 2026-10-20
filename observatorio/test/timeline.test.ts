import { afterAll, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inFlightCall, inFlightOf, readTimeline } from "../src/sources/timeline.ts";
import type { RunSummary } from "../src/sources/runs.ts";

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

  test("llm_call com compactAtTokens e contextWindow: campos estruturados; ausentes ou com tipo errado, nada", () => {
    const ts = "2026-10-04T10:00:00Z";
    const dir = runDirWith("contexto", [
      { seq: 1, ts, kind: "llm_call", model: "m", inTokens: 1000, outTokens: 1, usd: 0, compactAtTokens: 150000, contextWindow: 400000 },
      { seq: 2, ts, kind: "llm_call", model: "m", inTokens: 1000, outTokens: 1, usd: 0, compactAtTokens: "x" },
    ]);
    const [a, b] = readTimeline(dir);
    expect(a).toMatchObject({ compactAtTokens: 150000, contextWindow: 400000 });
    expect("compactAtTokens" in (b ?? {})).toBe(false);
    expect("contextWindow" in (b ?? {})).toBe(false);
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

const T0 = Date.parse("2026-10-12T10:00:00Z");
const at = (s: number): string => new Date(T0 + s * 1000).toISOString();

describe("inFlightCall: chamada ao modelo em voo", () => {
  test("llm_start sem llm_call posterior do mesmo agente → em voo, com agente, modelo e desde", () => {
    const tl = readTimeline(
      runDirWith("voo-aberto", [
        { seq: 1, ts: at(0), kind: "run_start", task: "t" },
        { seq: 2, ts: at(1), kind: "llm_start", agent: "main", iteration: 1, model: "gpt-x" },
        { seq: 3, ts: at(6), kind: "llm_call", agent: "main", iteration: 1, model: "gpt-x", durationMs: 5000 },
        { seq: 4, ts: at(7), kind: "tool_call", agent: "main", tool: "read_file", result: "ok" },
        { seq: 5, ts: at(8), kind: "llm_start", agent: "main", iteration: 2, model: "gpt-x" },
      ]),
    );
    expect(inFlightCall(tl)).toEqual({ agent: "main", model: "gpt-x", since: at(8) });
  });

  test("chamada fechada por llm_call ou llm_error do mesmo agente → null", () => {
    const fechada = readTimeline(
      runDirWith("voo-fechado", [
        { seq: 1, ts: at(0), kind: "llm_start", agent: "main", iteration: 1, model: "m" },
        { seq: 2, ts: at(5), kind: "llm_call", agent: "main", iteration: 1, model: "m" },
      ]),
    );
    expect(inFlightCall(fechada)).toBeNull();
    const erro = readTimeline(
      runDirWith("voo-erro", [
        { seq: 1, ts: at(0), kind: "llm_start", agent: "main", iteration: 1, model: "m" },
        { seq: 2, ts: at(5), kind: "llm_error", agent: "main", iteration: 1, model: "m", message: "x" },
      ]),
    );
    expect(inFlightCall(erro)).toBeNull();
  });

  test("llm_call de OUTRO agente não fecha a chamada; com várias abertas vale a mais antiga", () => {
    const tl = readTimeline(
      runDirWith("voo-dois-agentes", [
        { seq: 1, ts: at(0), kind: "llm_start", agent: "implementer", iteration: 3, model: "a" },
        { seq: 2, ts: at(2), kind: "llm_start", agent: "reviewer", iteration: 1, model: "b" },
        { seq: 3, ts: at(4), kind: "llm_call", agent: "reviewer", iteration: 1, model: "b" },
        { seq: 4, ts: at(5), kind: "llm_start", agent: "reviewer", iteration: 2, model: "b" },
      ]),
    );
    expect(inFlightCall(tl)).toEqual({ agent: "implementer", model: "a", since: at(0) });
  });

  test("run sem llm_start (antigo) → null", () => {
    const tl = readTimeline(runDirWith("voo-antigo", [{ seq: 1, ts: at(0), kind: "llm_call", agent: "main", model: "m" }]));
    expect(inFlightCall(tl)).toBeNull();
  });
});

describe("inFlightOf: só para run em andamento", () => {
  const tl = readTimeline(
    runDirWith("voo-estado", [{ seq: 1, ts: at(0), kind: "llm_start", agent: "main", iteration: 1, model: "m" }]),
  );
  const resumo = (outcome: string, paused = false): Pick<RunSummary, "outcome" | "paused"> => ({ outcome, paused });
  test("running → a chamada aberta; terminado ou pausado → null", () => {
    expect(inFlightOf(resumo("running"), tl)).toEqual({ agent: "main", model: "m", since: at(0) });
    expect(inFlightOf(resumo("ok"), tl)).toBeNull();
    expect(inFlightOf(resumo("failed"), tl)).toBeNull();
    expect(inFlightOf(resumo("running", true), tl)).toBeNull();
  });
});

describe("slow: llm_call acima do p95 do run", () => {
  const chamadas = (duracoes: number[]): unknown[] =>
    duracoes.map((d, i) => ({ seq: i + 1, ts: at(i), kind: "llm_call", agent: "main", model: "m", durationMs: d }));

  test("com ≥ 10 llm_call, só a chamada acima do p95 ganha slow: true", () => {
    const tl = readTimeline(runDirWith("lento-10", chamadas([5000, 6000, 5500, 7000, 8000, 6500, 5200, 9000, 10000, 372000])));
    expect(tl.filter((e) => e.slow === true).map((e) => e.durationMs)).toEqual([372000]);
    // As demais não carregam a chave.
    expect(tl.filter((e) => "slow" in e).length).toBe(1);
  });

  test("com menos de 10 llm_call, nada é marcado", () => {
    const tl = readTimeline(runDirWith("lento-9", chamadas([5000, 6000, 5500, 7000, 8000, 6500, 5200, 9000, 372000])));
    expect(tl.some((e) => "slow" in e)).toBe(false);
  });

  test("durações iguais: nenhuma fica acima do p95", () => {
    const tl = readTimeline(runDirWith("lento-iguais", chamadas(Array.from({ length: 12 }, () => 5000))));
    expect(tl.some((e) => "slow" in e)).toBe(false);
  });
});

// hx ADR-0043: ledger por critério e painel de juízes visíveis no detalhe da linha do tempo.
describe("readTimeline: revisão por critério", () => {
  test("review_ledger resume falhando/total e o critério mais antigo; review_panel lista os juízes", () => {
    const ts = "2026-10-13T10:00:00Z";
    const tl = readTimeline(
      runDirWith("ledger", [
        { seq: 1, ts, kind: "review_ledger", round: 3, approved: false, total: 7, failing: ["C1"], oldest: { id: "C1", rounds: 3, since: 1 } },
        { seq: 2, ts, kind: "review_ledger", round: 4, approved: true, total: 7, failing: [] },
        { seq: 3, ts, kind: "review_panel", judges: ["claude-opus-5-5", "gemini-3-flash"], verdicts: ["approved", "rejected"], approved: false },
      ]),
    );
    expect(tl[0]).toMatchObject({ detail: "1/7 falhando (C1 há 3 rodadas)", ok: false });
    expect(tl[1]).toMatchObject({ detail: "7/7 atendidos", ok: true });
    expect(tl[2]).toMatchObject({ detail: "painel: claude-opus-5-5 ✓ · gemini-3-flash ✗", ok: false });
  });
});

describe("readTimeline: acessos (web e permissões)", () => {
  const tl = readTimeline(fromFixture("acessos", join(import.meta.dir, "fixtures", "acessos", "events.jsonl")));
  const bySeq = (seq: number) => tl.find((e) => e.seq === seq);

  test("web_access traz ferramenta, URL ou busca, status, tamanho, desfecho e o worker", () => {
    expect(bySeq(3)).toMatchObject({
      kind: "web_access",
      tool: "web_fetch",
      access: {
        url: "https://docs.example.org/api/search",
        finalUrl: "https://docs.example.org/api/search",
        status: 200,
        bytes: 18432,
        ms: 412,
        outcome: "ok",
      },
    });
    expect(bySeq(3)?.detail).toBe("web_fetch https://docs.example.org/api/search 200");
    expect(bySeq(5)).toMatchObject({
      reason: "HTTP 404 from https://docs.example.org/api/old",
      access: { url: "https://docs.example.org/api/old", status: 404, bytes: 0, outcome: "error" },
    });
    expect(bySeq(7)).toMatchObject({
      tool: "web_search",
      phase: "worker",
      access: { query: "bun spawn timeout", workerId: "w1", profile: "researcher", outcome: "ok" },
    });
  });

  test("authorization_granted, auto_command, auto_blocked e tool_call_blocked trazem quem, o quê e por quê", () => {
    expect(bySeq(8)).toMatchObject({
      kind: "auto_blocked",
      agent: "implementer",
      tool: "run_command",
      reason: "needs authorization from the manager",
      access: { command: "rm -rf build", classification: "destructive", floor: false },
    });
    expect(bySeq(9)).toMatchObject({
      kind: "authorization_granted",
      agent: "implementer",
      reason: "clean build output before rebuilding",
      access: { pattern: "rm -rf build", by: "manager", grantId: "g1" },
    });
    expect(bySeq(10)).toMatchObject({
      kind: "auto_command",
      agent: "implementer",
      access: { command: "rm -rf build", classification: "destructive", authorizedBy: "manager" },
    });
    expect(bySeq(11)).toMatchObject({
      kind: "tool_call_blocked",
      agent: "implementer",
      tool: "write_file",
      access: { target: "docs/adr/ADR-0029.md" },
    });
    // o alvo do bloqueio não vira `target` (que é o agente delegado)
    expect("target" in (bySeq(11) ?? {})).toBe(false);
  });

  test("evento sem esses campos não ganha `access`", () => {
    expect("access" in (bySeq(2) ?? {})).toBe(false);
    expect("access" in (bySeq(4) ?? {})).toBe(false);
  });
});
