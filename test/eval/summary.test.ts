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

  it("Q59/M2: conta a aprovação falsa (revisor APPROVED, oráculo reprovou) por caso e no total", () => {
    const s = summarize([
      attempt({ case: "a", attempt: 1, pass: false, falseApproval: true }),
      attempt({ case: "a", attempt: 2, pass: true, falseApproval: false }),
      attempt({ case: "b", attempt: 1, pass: false }),
    ]);
    expect(s.falseApprovals).toBe(1);
    expect(s.cases.find((c) => c.case === "a")?.falseApprovals).toBe(1);
    expect(s.cases.find((c) => c.case === "b")?.falseApprovals).toBe(0);
    expect(formatSummary(s)).toContain(
      "aprovações falsas (revisor APPROVED, oráculo reprovou; M2): 1",
    );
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

  it("E1.5: reporta tokens totais, tokens por tarefa resolvida e wall_s por caso", () => {
    const s = summarize([
      attempt({ case: "a", tokens: 1000, wall_s: 30 }),
      attempt({ case: "a", attempt: 2, tokens: 3000, wall_s: 90, pass: false }),
      attempt({ case: "b", tokens: 2000, wall_s: 60 }),
    ]);
    expect(s.tokensTotal).toBe(6000);
    expect(s.tokensMean).toBe(2000);
    expect(s.tokensPerResolved).toBe(3000); // 6000 tokens / 2 resolvidas
    const a = s.cases.find((c) => c.case === "a");
    expect(a?.tokensMean).toBe(2000);
    expect(a?.wallMean).toBe(60);
    const text = formatSummary(s);
    expect(text).toContain("tokens totais: 6000");
    expect(text).toMatch(/a: .*tokens médios 2000.*wall_s médio 60\.0/);
  });

  it("E1.5: tokens por resolvida é null quando nada passa; provider/config fora da soma", () => {
    const s = summarize([
      attempt({ case: "a", pass: false, tokens: 500 }),
      attempt({ case: "a", attempt: 2, pass: false, failureClass: "provider", tokens: 9999 }),
    ]);
    expect(s.tokensTotal).toBe(500);
    expect(s.tokensPerResolved).toBeNull();
  });

  it("E1.5: métrica de custo é tokens quando o USD equivalente total é 0 (proxy por assinatura)", () => {
    const zero = summarize([attempt({ case: "a", usdEquivalent: 0 })]);
    expect(zero.costMetric).toBe("tokens");
    expect(formatSummary(zero)).toContain("custo (tokens)");
    const paid = summarize([attempt({ case: "a", usdEquivalent: 0.5 })]);
    expect(paid.costMetric).toBe("usd");
    expect(formatSummary(paid)).toContain("custo: USD");
  });

  it("E1.5: separa passes limpos (sem failureClass) de passes com falha de agente", () => {
    const s = summarize([
      attempt({ case: "a" }),
      attempt({ case: "a", attempt: 2, outcome: "completed_unreviewed", failureClass: "agent" }),
      attempt({ case: "a", attempt: 3, pass: false, outcome: "failed", failureClass: "agent" }),
    ]);
    expect(s.passes).toBe(2);
    expect(s.cleanPasses).toBe(1);
    expect(s.cases[0]?.cleanPasses).toBe(1);
    expect(formatSummary(s)).toContain("passes limpos: 1/2");
  });
});
