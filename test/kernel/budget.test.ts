// paridade: reference/tests/test_budget.py, test_budget_quota.py
import { expect, test } from "bun:test";
import {
  BudgetExceeded,
  Spend,
  capFor,
  childBudget,
  defaultBudget,
} from "../../src/kernel/budget.ts";

const U = (i: number, o: number, c: number) => ({ inputTokens: i, outputTokens: o, costUsd: c });

test("circuit breaker por custo", () => {
  const b = defaultBudget({ maxUsd: 0.1 });
  const s = new Spend();
  s.addLlm(U(100, 50, 0.09));
  s.check(b); // dentro
  s.addLlm(U(100, 50, 0.02));
  expect(() => s.check(b)).toThrow(BudgetExceeded);
  try {
    s.check(b);
  } catch (e) {
    expect((e as BudgetExceeded).limit).toBe("maxUsd");
  }
});

test("circuit breaker por chamadas", () => {
  const b = defaultBudget({ maxLlmCalls: 2 });
  const s = new Spend();
  s.addLlm(U(10, 10, 0));
  s.addLlm(U(10, 10, 0));
  expect(() => s.check(b)).toThrow(BudgetExceeded);
});

test("childBudget fatia e corta a recursao", () => {
  const parent = defaultBudget({ maxUsd: 1, maxSubagentDepth: 2 });
  const child = childBudget(parent, 0.3);
  expect(child.maxUsd).toBeCloseTo(0.3);
  expect(child.maxSubagentDepth).toBe(1);
  expect(child.maxCorrectionLoops).toBe(0);
  expect(childBudget(child, 0.3).maxSubagentDepth).toBe(0);
});

test("check: teto rígido 0 fica desligado mesmo com gasto alto", () => {
  const b = defaultBudget(); // todos os tetos rígidos = 0 por padrão
  const s = new Spend();
  s.addLlm(U(9_999_999, 9_999_999, 9_999));
  s.bump("toolCalls", 100_000);
  s.bumpSubscription("claude", 100_000);
  expect(() => s.check(b)).not.toThrow();
});

test("childBudget: teto desligado no pai continua desligado no filho", () => {
  const child = childBudget(defaultBudget(), 0.3);
  expect(child.maxUsd).toBe(0);
  expect(child.maxLlmCalls).toBe(0);
  expect(child.maxToolCalls).toBe(0);
  expect(child.maxWallSeconds).toBe(0);
  const s = new Spend();
  s.addLlm(U(9_999_999, 9_999_999, 9_999));
  expect(() => s.check(child)).not.toThrow();
});

test("cota per-provider e independente", () => {
  const b = defaultBudget({ maxSubscriptionCalls: { codex: 2, claude: 5 } });
  const s = new Spend();
  s.bumpSubscription("codex");
  s.bumpSubscription("codex");
  expect(() => s.check(b)).toThrow(/maxSubscriptionCalls\[codex\]/);
  const s2 = new Spend();
  s2.bumpSubscription("claude");
  expect(() => s2.check(b)).not.toThrow();
});

test("int no maxSubscriptionCalls vira _default", () => {
  const b = defaultBudget({ maxSubscriptionCalls: 3 as unknown as Record<string, number> });
  expect(b.maxSubscriptionCalls).toEqual({ _default: 3 });
  expect(capFor(b, "qualquer")).toBe(3);
});

test("warnings: só limites ligados e já cruzados, com >=", () => {
  const b = defaultBudget({ warnUsd: 0.1, warnTokens: 1000 });
  const s = new Spend();
  s.addLlm(U(400, 100, 0.05)); // usd 0.05, tokens 500
  expect(s.warnings(b)).toEqual([]);
  s.addLlm(U(400, 100, 0.05)); // usd 0.10, tokens 1000 — cruza os dois (>=)
  expect(s.warnings(b).sort()).toEqual(["warnTokens", "warnUsd"]);
});

test("warnings: limiar 0 fica desligado mesmo com gasto alto", () => {
  const b = defaultBudget({ warnUsd: 0, warnTokens: 0 });
  const s = new Spend();
  s.addLlm(U(999_999, 999_999, 999));
  expect(s.warnings(b)).toEqual([]);
});

test("warnings não altera o circuit breaker (check)", () => {
  const b = defaultBudget({ warnUsd: 0.01, maxUsd: 1 });
  const s = new Spend();
  s.addLlm(U(10, 10, 0.5));
  expect(s.warnings(b)).toEqual(["warnUsd"]);
  expect(() => s.check(b)).not.toThrow(); // 0.5 < maxUsd 1
});

test("childBudget escala warnUsd e warnTokens", () => {
  const parent = defaultBudget({ warnUsd: 0.3, warnTokens: 1000 });
  const child = childBudget(parent, 0.5);
  expect(child.warnUsd).toBeCloseTo(0.15);
  expect(child.warnTokens).toBe(500);
});

test("usdEquivalent acumula à parte de usd e não dispara o circuit breaker", () => {
  const b = defaultBudget({ maxUsd: 0.1 });
  const s = new Spend();
  s.usdEquivalent += 5.0;
  expect(s.usd).toBe(0);
  expect(() => s.check(b)).not.toThrow();
  expect(s.toJSON().usdEquivalent).toBe(5);
});

test("subscriptionFor devolve a contagem por provedor (0 se ausente)", () => {
  const s = new Spend();
  expect(s.subscriptionFor("claude")).toBe(0);
  s.bumpSubscription("claude");
  s.bumpSubscription("claude");
  expect(s.subscriptionFor("claude")).toBe(2);
  s.bumpSubscription("claude", -1);
  expect(s.subscriptionFor("claude")).toBe(1);
});
