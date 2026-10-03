// Amostras sintéticas de tentativas para os testes da Q11.
import type { Attempt } from "../../src/eval/types.ts";

export function attempt(over: Partial<Attempt> & { case: string }): Attempt {
  return {
    suite: "smoke",
    attempt: 1,
    ts: "2026-10-03T00:00:00Z",
    pass: true,
    oracleExit: 0,
    outcome: "completed",
    failureClass: null,
    usdEquivalent: 1,
    tokens: 1000,
    tokensCached: 0,
    inputTokens: 800,
    iterations: 10,
    wall_s: 60,
    tools: {},
    runId: null,
    ...over,
  };
}

/** k tentativas por caso; `pass[i]` é a lista de acertos do caso i. */
export function arm(
  pass: boolean[][],
  usd: number | ((c: number, k: number) => number),
  extra?: (c: number, k: number) => Partial<Attempt>,
): Attempt[] {
  const out: Attempt[] = [];
  pass.forEach((runs, c) => {
    runs.forEach((p, k) => {
      out.push(
        attempt({
          case: `c${c + 1}`,
          attempt: k + 1,
          pass: p,
          oracleExit: p ? 0 : 1,
          usdEquivalent: typeof usd === "number" ? usd : usd(c, k),
          ...(extra?.(c, k) ?? {}),
        }),
      );
    });
  });
  return out;
}
