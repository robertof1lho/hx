// SPEC-0013 Q11.4 e Q11.6: resumo da suíte.
import { describe, expect, it } from "bun:test";
import { formatSummary, summarize } from "../../src/eval/summary.ts";
import { attempt } from "./fixtures.ts";

describe("summarize", () => {
  it("Q11.4: provider e config saem do denominador e aparecem à parte", () => {
    const s = summarize([
      attempt({ case: "a", attempt: 1, pass: true }),
      attempt({ case: "a", attempt: 2, pass: false, failureClass: "provider", outcome: "error" }),
      attempt({ case: "a", attempt: 3, pass: false, failureClass: "config", outcome: "error" }),
      attempt({ case: "b", attempt: 1, pass: false, failureClass: "agent", outcome: "failed" }),
      attempt({ case: "b", attempt: 2, pass: true }),
      attempt({ case: "b", attempt: 3, pass: true }),
    ]);
    expect(s.attempts).toBe(6);
    expect(s.excluded).toEqual({ provider: 1, config: 1, total: 2 });
    expect(s.valid).toBe(4);
    const a = s.cases.find((c) => c.case === "a");
    expect(a?.valid).toBe(1);
    expect(a?.pass1).toBe(1);
    expect(a?.passK).toBe(true);
    const b = s.cases.find((c) => c.case === "b");
    expect(b?.pass1).toBeCloseTo(2 / 3);
    expect(b?.passK).toBe(false);
    expect(s.pass1).toBeCloseTo((1 + 2 / 3) / 2);
    expect(s.failureClasses).toEqual({ provider: 1, config: 1, agent: 1 });
    // 2/6 = 1/3 não passa do limite; comparação ainda válida
    expect(s.invalid).toBe(false);
    expect(formatSummary(s)).toContain("excluídas");
  });

  it("Q11.4: mais de 1/3 de provider/config invalida a comparação", () => {
    const s = summarize([
      attempt({ case: "a", attempt: 1, failureClass: "provider", pass: false }),
      attempt({ case: "a", attempt: 2, failureClass: "provider", pass: false }),
      attempt({ case: "a", attempt: 3, pass: true }),
    ]);
    expect(s.invalid).toBe(true);
  });

  it("Q11.6: resumo traz taxa de edit_file com ERRO e run_command BLOQUEADO", () => {
    const s = summarize([
      attempt({
        case: "a",
        tools: {
          edit_file: { calls: 8, erro: 2, bloqueado: 0 },
          run_command: { calls: 4, erro: 0, bloqueado: 1 },
        },
      }),
      attempt({
        case: "a",
        attempt: 2,
        tools: { edit_file: { calls: 2, erro: 0, bloqueado: 0 } },
      }),
    ]);
    expect(s.editFileError).toEqual({ calls: 10, count: 2, rate: 0.2 });
    expect(s.runCommandBlocked).toEqual({ calls: 4, count: 1, rate: 0.25 });
    const text = formatSummary(s);
    expect(text).toContain("edit_file ERRO");
    expect(text).toContain("run_command BLOQUEADO");
  });

  it("custo por tarefa resolvida e cacheHitRate", () => {
    const s = summarize([
      attempt({ case: "a", usdEquivalent: 2, tokensCached: 400, inputTokens: 800 }),
      attempt({ case: "a", attempt: 2, pass: false, usdEquivalent: 2, inputTokens: 800 }),
    ]);
    expect(s.usdTotal).toBe(4);
    expect(s.usdPerResolved).toBe(4);
    expect(s.cacheHitRate).toBeCloseTo(0.25);
  });
});
