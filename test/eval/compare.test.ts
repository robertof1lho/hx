// SPEC-0013 Q11.5: comparador A×B com regressão e "dentro do ruído" (bootstrap).
import { describe, expect, it } from "bun:test";
import { compareRuns } from "../../src/eval/compare.ts";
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
});
