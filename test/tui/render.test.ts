import { expect, test } from "bun:test";
// paridade: reference/tests/test_render.py
import type { SendResult } from "../../src/orchestrator/session.ts";
import { eventToLine, resultSummary, withoutAnsi } from "../../src/tui/render.ts";

test("eventos ocultos → null", () => {
  for (const kind of [
    "run_start",
    "run_end",
    "session_open",
    "agent_done",
    "agent_settled",
    "agentic_run_start",
    "agentic_run_end",
    "context_compacted",
    "llm_call",
    "llm_start",
    "usage_estimated",
  ]) {
    expect(eventToLine({ kind })).toBeNull();
  }
});

test("tool_call → atividade compacta no estilo Ran", () => {
  const line = eventToLine({
    kind: "tool_call",
    tool: "run_command",
    args: JSON.stringify({ command: "bun test" }),
    result: "exit=0\n183 pass",
  });
  expect(line).not.toBeNull();
  expect(line?.dim).toBe(true);
  expect(line?.text).toBe("• Ran bun test\n  └ exit=0\n    183 pass");
});

test("agent_start depth 0 → null; depth > 0 → linha cyan", () => {
  expect(eventToLine({ kind: "agent_start", agent: "main", depth: 0 })).toBeNull();
  const line = eventToLine({ kind: "agent_start", agent: "researcher", depth: 1 });
  expect(line).toEqual({ text: "  ↳ researcher working…", color: "cyan" });
});

test("mensagem do usuário usa somente seta e resposta não ganha rótulo", () => {
  expect(eventToLine({ kind: "interactive_session_start", task: "corrija o bug" })).toEqual({
    text: "❯ corrija o bug",
    color: "cyan",
    bold: true,
  });
  expect(eventToLine({ kind: "interactive_session_response", text: "pronto" })).toEqual({
    text: "pronto",
  });
});

test("steering_injected → linha magenta", () => {
  expect(eventToLine({ kind: "steering_injected", text: "vira à esquerda" })).toEqual({
    text: "→ [steering] vira à esquerda",
    color: "magenta",
  });
});

test("validation → verde se passou, vermelho se não", () => {
  expect(eventToLine({ kind: "validation", summary: "testes=ok", passed: true })).toEqual({
    text: "validação: testes=ok",
    color: "green",
  });
  expect(eventToLine({ kind: "validation", summary: "testes=FALHOU", passed: false })).toEqual({
    text: "validação: testes=FALHOU",
    color: "red",
  });
});

test("budget_warning → linha amarela com ⚠", () => {
  const line = eventToLine({ kind: "budget_warning", limit: "warnUsd", usd: 0.12, tokens: 3400 });
  expect(line?.color).toBe("yellow");
  expect(line?.text).toBe("⚠ warnUsd — $0.12 estimado, 3400 tokens");
});

test("budget_stop / review_inconclusive → linha amarela com o motivo", () => {
  expect(eventToLine({ kind: "budget_stop", limit: "maxUsd" })).toEqual({
    text: "budget_stop: maxUsd",
    color: "yellow",
  });
  expect(eventToLine({ kind: "review_inconclusive", reason: "max_iterations" })).toEqual({
    text: "review_inconclusive: max_iterations",
    color: "yellow",
  });
});

test("review / review_sem_veredito → bold APROVADO|REPROVADO", () => {
  expect(eventToLine({ kind: "review", approved: true })).toEqual({
    text: "revisor: APROVADO",
    bold: true,
  });
  expect(eventToLine({ kind: "review_sem_veredito", approved: false })).toEqual({
    text: "revisor: REPROVADO",
    bold: true,
  });
});

test("interrupted → linha amarela", () => {
  expect(eventToLine({ kind: "interrupted" })).toEqual({ text: "⏸ interrompido", color: "yellow" });
});

test("evento desconhecido → linha dim com o kind cru", () => {
  expect(eventToLine({ kind: "coisa_nova" })).toEqual({ text: "coisa_nova", dim: true });
});

test("resultSummary: com e sem gateSummary", () => {
  const base: SendResult = { outcome: "settled", gateSummary: null, text: "" };
  expect(resultSummary(base)).toBe("settled");
  expect(resultSummary({ ...base, gateSummary: "testes=ok" })).toBe("settled  ·  gates: testes=ok");
});

test("U2d: withoutAnsi remove OSC terminado por BEL e por ST, além de CSI", () => {
  const link = "\u001b]8;;https://exemplo.dev\u0007texto\u001b]8;;\u0007";
  expect(withoutAnsi(link)).toBe("texto");
  expect(withoutAnsi("\u001b]0;título\u001b\\a\u001b[31mb\u001b[0m")).toBe("ab");
  expect(withoutAnsi("\u001b]0;sem terminador")).toBe("");
});
