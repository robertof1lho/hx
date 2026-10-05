// paridade: reference/tests/test_budget.py, test_budget_quota.py
import { expect, test } from "bun:test";
import {
  BudgetExceeded,
  Spend,
  capFor,
  childBudget,
  childBudgetFrom,
  defaultBudget,
} from "../../src/kernel/budget.ts";

const U = (i: number, o: number, c: number) => ({ inputTokens: i, outputTokens: o, costUsd: c });

// B3: o Spend é compartilhado e cumulativo desde o início do run. Um teto filho
// absoluto (childBudget: 80 * 0.5 = 40) comparado a esse Spend deixa o filho sem
// nenhuma chamada quando o pai já gastou 40 — o sintoma "gasto=40 teto=40".
test("B3: childBudget absoluto contra Spend compartilhado esgota o filho antes de começar", () => {
  const b = defaultBudget({ maxLlmCalls: 80 });
  const s = new Spend();
  for (let i = 0; i < 40; i++) s.addLlm(U(1, 1, 0));
  expect(() => s.check(childBudget(b, 0.5))).toThrow("gasto=40 teto=40");
  expect(() => s.check(childBudgetFrom(b, s, 0.5))).not.toThrow();
});

test("B3: childBudgetFrom dá a fatia a partir do gasto atual, limitada ao teto global", () => {
  const b = defaultBudget({ maxLlmCalls: 80, maxToolCalls: 100, maxUsd: 1, maxTokens: 1000 });
  const s = new Spend();
  for (let i = 0; i < 40; i++) s.addLlm(U(5, 5, 0.01));
  s.bump("toolCalls", 90);
  const c = childBudgetFrom(b, s, 0.5);
  expect(c.maxLlmCalls).toBe(80); // min(80, 40 + 40)
  expect(c.maxToolCalls).toBe(100); // min(100, 90 + 50)
  expect(c.maxTokens).toBe(900); // min(1000, 400 + 500)
  expect(c.maxUsd).toBeCloseTo(0.9);
  expect(childBudgetFrom(b, new Spend(), 0.5).maxLlmCalls).toBe(40);
  // desligado continua desligado
  expect(childBudgetFrom(defaultBudget(), s, 0.5).maxLlmCalls).toBe(0);
});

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

test("Q06.9: estimativa de assinatura não dispara o circuit breaker (max_usd mede só usd)", () => {
  const b = defaultBudget({ maxUsd: 0.1 });
  const s = new Spend();
  s.usdSubscription += 5.0;
  expect(s.usd).toBe(0);
  expect(() => s.check(b)).not.toThrow();
  expect(s.toJSON().usdSubscription).toBe(5);
  s.addLlm({ inputTokens: 10, outputTokens: 1, costUsd: 0.2 });
  expect(() => s.check(b)).toThrow(BudgetExceeded);
});

test("Q06.8: usdEquivalent = usd + usdSubscription, em campos estáveis do spend", () => {
  const s = new Spend();
  s.addLlm({ inputTokens: 1000, outputTokens: 100, costUsd: 0.084, costKnown: true });
  expect(s.usdEquivalent).toBeCloseTo(0.084, 9); // chamada de modelo já entra no equivalente
  s.usdSubscription += 0.4; // estimativa de `claude -p` (fora do max_usd)
  const j = s.toJSON();
  expect(j.usd).toBeCloseTo(0.084, 9);
  expect(j.usdSubscription).toBeCloseTo(0.4, 9);
  expect(j.usdEquivalent).toBeCloseTo(0.484, 9);
  expect(s.usd).toBeCloseTo(0.084, 9); // max_usd não vê a estimativa
});

test("Q06.8: sem chamadas, os três campos de custo são 0 (nunca ausentes)", () => {
  expect(new Spend().toJSON()).toMatchObject({ usd: 0, usdSubscription: 0, usdEquivalent: 0 });
});

test("Q06.11: tokens de criação de cache entram no spend e no report", () => {
  const s = new Spend();
  s.addLlm({
    inputTokens: 100,
    outputTokens: 1,
    costUsd: 0,
    cachedInputTokens: 40,
    cacheCreationInputTokens: 20,
  });
  expect(s.toJSON()).toMatchObject({ tokensCached: 40, tokensCacheCreation: 20 });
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

test("Q06.3/Q06.4: spend registra usdKnown e tokens em cache", () => {
  const s = new Spend();
  s.addLlm({ inputTokens: 100, outputTokens: 5, costUsd: 1, cachedInputTokens: 40 });
  expect(s.toJSON()).toMatchObject({ usdKnown: true, tokensCached: 40, tokensUncached: 60 });
  s.addLlm({ inputTokens: 1, outputTokens: 1, costUsd: 0, costKnown: false });
  expect(s.toJSON().usdKnown).toBe(false);
});

test("Q12.1: report.spend.cacheHitRate = tokensCached / inputTokens", () => {
  const s = new Spend();
  expect(s.toJSON().cacheHitRate).toBe(0); // sem entrada: 0, nunca NaN
  s.addLlm({ inputTokens: 1000, outputTokens: 10, costUsd: 0, cachedInputTokens: 600 });
  s.addLlm({ inputTokens: 1000, outputTokens: 10, costUsd: 0, cachedInputTokens: 200 });
  const j = s.toJSON();
  expect(j.cacheHitRate).toBe(Number(j.tokensCached) / Number(j.inputTokens));
  expect(j.cacheHitRate).toBe(0.4);
});

test("IDLE (A38): o filho herda o tempo de parede e o limite ocioso do pai, sem fatiar", () => {
  const b = defaultBudget({ maxWallSeconds: 10800, maxIdleSeconds: 3600, maxUsd: 10 });
  const s = new Spend();
  for (const child of [childBudget(b, 0.3), childBudgetFrom(b, s, 0.3)]) {
    expect(child.maxWallSeconds).toBe(10800);
    expect(child.maxIdleSeconds).toBe(3600);
    expect(child.maxUsd).toBe(3); // custo continua fatiado
  }
});
