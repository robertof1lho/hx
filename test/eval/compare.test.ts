// SPEC-0013 Q11.5: comparador A×B com regressão e "dentro do ruído" (bootstrap).
import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import { readAttempts } from "../../src/cli-commands/eval.ts";
import { compareRuns, formatComparison } from "../../src/eval/compare.ts";
import { arm } from "./fixtures.ts";

const ALL = [true, true, true];
const NONE = [false, false, false];

describe("compareRuns", () => {
  it("Q11.5: pass@1 caindo mais de 1 tarefa é regressão", () => {
    const a = arm([ALL, ALL, ALL, ALL, ALL], 1);
    const b = arm([ALL, ALL, ALL, NONE, NONE], 1);
    const r = compareRuns(a, b);
    expect(r.deltaSolved).toBeCloseTo(-2);
    expect(r.regression).toBe(true);
    expect(r.reasons.join(" ")).toContain("pass@1");
    expect(r.verdict).toBe("regressão");
  });

  it("Q11.5: queda de exatamente 1 tarefa não é regressão", () => {
    const a = arm([ALL, ALL, ALL, ALL, ALL], 1);
    const b = arm([ALL, ALL, ALL, ALL, NONE], 1);
    expect(compareRuns(a, b).regression).toBe(false);
  });

  it("Q11.5: USD subindo mais de 25% é regressão", () => {
    const a = arm([ALL, ALL, ALL, ALL, ALL], 1);
    const b = arm([ALL, ALL, ALL, ALL, ALL], 1.3);
    const r = compareRuns(a, b);
    expect(r.deltaUsdPct).toBeCloseTo(0.3);
    expect(r.regression).toBe(true);
    expect(r.reasons.join(" ")).toContain("USD");
  });

  it("Q11.5: variação pequena e ruidosa sai como 'dentro do ruído'", () => {
    const noisy = (c: number, k: number) => [0.6, 1.4, 1.0][(c + k) % 3] ?? 1;
    const a = arm([[true, false, true], [true, true, false], ALL, [false, true, true], ALL], noisy);
    const b = arm(
      [[false, true, true], [true, false, true], ALL, [true, true, false], [true, false, true]],
      (c, k) => noisy(c, k + 1) * 1.05,
    );
    const r = compareRuns(a, b, { iterations: 2000, seed: 7 });
    expect(r.regression).toBe(false);
    expect(r.solvedCi[0]).toBeLessThanOrEqual(0);
    expect(r.solvedCi[1]).toBeGreaterThanOrEqual(0);
    expect(r.noise.solved).toBe(true);
    expect(r.noise.usd).toBe(true);
    expect(r.verdict).toBe("dentro do ruído");
  });

  it("Q11.5: bootstrap é determinístico com a mesma semente", () => {
    const a = arm([[true, false, true], ALL], (c, k) => 1 + c + k / 10);
    const b = arm([ALL, [false, true, true]], (c, k) => 1.1 + c + k / 10);
    expect(compareRuns(a, b, { seed: 3 })).toEqual(compareRuns(a, b, { seed: 3 }));
  });

  it("Q11.5: tentativas provider/config ficam fora da comparação", () => {
    const a = arm([ALL, ALL], 1);
    const b = arm([ALL, ALL], 1).map((t, i) =>
      i === 0 ? { ...t, pass: false, failureClass: "provider", usdEquivalent: 0 } : t,
    );
    const r = compareRuns(a, b);
    expect(r.deltaSolved).toBeCloseTo(0);
    expect(r.regression).toBe(false);
  });

  it("E1.6: com USD 0 nos dois braços, tokens +30% por tentativa é regressão", () => {
    const a = arm([ALL, ALL, ALL], 0, () => ({ tokens: 1000 }));
    const b = arm([ALL, ALL, ALL], 0, () => ({ tokens: 1300 }));
    const r = compareRuns(a, b);
    expect(r.costMetric).toBe("tokens");
    expect(r.deltaCostPct).toBeCloseTo(0.3);
    expect(r.regression).toBe(true);
    expect(r.reasons.join(" ")).toContain("tokens");
    expect(formatComparison(r)).toContain("tokens por tentativa");
  });

  it("E1.6: com USD > 0 a métrica segue sendo USD e tokens não disparam regressão", () => {
    const a = arm([ALL, ALL], 1, () => ({ tokens: 1000 }));
    const b = arm([ALL, ALL], 1, () => ({ tokens: 5000 }));
    const r = compareRuns(a, b);
    expect(r.costMetric).toBe("usd");
    expect(r.regression).toBe(false);
    expect(r.tokensA).toBe(1000);
    expect(r.tokensB).toBe(5000);
  });

  it("E1.6: se só um braço tem USD 0, cai para tokens (USD não é comparável)", () => {
    const a = arm([ALL], 0, () => ({ tokens: 1000 }));
    const b = arm([ALL], 2, () => ({ tokens: 1000 }));
    expect(compareRuns(a, b).costMetric).toBe("tokens");
  });

  it("E1.6: reporta tokens e wall_s médios por caso nos dois braços", () => {
    const a = arm([ALL, ALL], 0, (c) => ({ tokens: 1000 * (c + 1), wall_s: 10 * (c + 1) }));
    const b = arm([ALL, ALL], 0, (c) => ({ tokens: 800 * (c + 1), wall_s: 20 * (c + 1) }));
    const r = compareRuns(a, b);
    expect(r.perCase).toEqual([
      { case: "c1", solvedA: 1, solvedB: 1, tokensA: 1000, tokensB: 800, wallA: 10, wallB: 20 },
      { case: "c2", solvedA: 1, solvedB: 1, tokensA: 2000, tokensB: 1600, wallA: 20, wallB: 40 },
    ]);
    expect(r.wallA).toBe(15);
    expect(r.wallB).toBe(30);
    const text = formatComparison(r);
    expect(text).toContain("c1:");
    expect(text).toContain("wall_s");
  });

  it("E1.6: ganho fora do ruído sem regressão vira veredito 'melhora'", () => {
    const a = arm([NONE, NONE, ALL, ALL], 0, () => ({ tokens: 1000 }));
    const b = arm([ALL, ALL, ALL, ALL], 0, () => ({ tokens: 900 }));
    const r = compareRuns(a, b);
    expect(r.regression).toBe(false);
    expect(r.solvedCi[0]).toBeGreaterThan(0);
    expect(r.verdict).toBe("melhora");
  });

  it("E1.6: custo caindo fora do ruído com pass@1 igual também é 'melhora'", () => {
    const a = arm([ALL, ALL, ALL], 0, () => ({ tokens: 1000 }));
    const b = arm([ALL, ALL, ALL], 0, () => ({ tokens: 600 }));
    const r = compareRuns(a, b);
    expect(r.costPctCi[1]).toBeLessThan(0);
    expect(r.verdict).toBe("melhora");
  });

  it("E1.6: o baseline versionado (USD 0 em todas as tentativas) compara por tokens", () => {
    const baseline = readAttempts(
      join(import.meta.dir, "..", "..", "evals", "baselines", "baseline-f05ae73.json"),
    );
    expect(baseline.length).toBeGreaterThan(0);
    const r = compareRuns(baseline, baseline);
    expect(r.costMetric).toBe("tokens");
    expect(r.deltaCostPct).toBe(0);
    expect(r.tokensA).toBeGreaterThan(0);
    expect(r.perCase.length).toBe(5);
    expect(r.verdict).toBe("dentro do ruído");
  });
});
