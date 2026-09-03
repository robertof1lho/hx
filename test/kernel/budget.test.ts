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
