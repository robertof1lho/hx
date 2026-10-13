// Mapa de [quota] padrão: sem a seção, todo llm_call registra qual assinatura o atendeu
// (`provider`). Os tetos de assinatura continuam desligados: o mapa muda log e contagem, não parada.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_QUOTA, loadConfig } from "../../src/config/index.ts";
import { Spend, defaultBudget } from "../../src/kernel/budget.ts";
import { providerFor } from "../../src/kernel/quota.ts";

const EMPTY_HOME = mkdtempSync(join(tmpdir(), "hx-home-empty-"));
const PREV_HOME = process.env.HX_HOME;
beforeAll(() => {
  process.env.HX_HOME = EMPTY_HOME;
});
afterAll(() => {
  // biome-ignore lint/performance/noDelete: preciso remover a env var, não vazá-la como "undefined"
  if (PREV_HOME === undefined) delete process.env.HX_HOME;
  else process.env.HX_HOME = PREV_HOME;
});

function withToml(body: string): string {
  const d = mkdtempSync(join(tmpdir(), "hx-cfg-quota-"));
  writeFileSync(join(d, "config.toml"), body);
  return d;
}

test("sem [quota]: vale o mapa padrão (gpt → codex, claude → claude, gemini → gemini)", async () => {
  const cfg = await loadConfig(withToml('[models]\nmain = "gpt-5.5"\n'));
  expect(DEFAULT_QUOTA).toEqual({ "gpt-*": "codex", "claude-*": "claude", "gemini-*": "gemini" });
  expect(cfg.quota).toEqual(DEFAULT_QUOTA);
  expect(Object.keys(cfg.quota)).toEqual(["gpt-*", "claude-*", "gemini-*"]);
  // cópia: mexer no config carregado não muda o padrão
  expect(cfg.quota).not.toBe(DEFAULT_QUOTA);
});

test("[quota] explícito vence e vale como escrito", async () => {
  const cfg = await loadConfig(withToml('[quota]\n"gpt-*" = "openai"\n'));
  expect(cfg.quota).toEqual({ "gpt-*": "openai" });
});

test("[quota] explícito vazio continua vazio", async () => {
  const cfg = await loadConfig(withToml("[quota]\n"));
  expect(cfg.quota).toEqual({});
});

test("providerFor sob o padrão: claude-sonnet-5-5 → claude", async () => {
  const cfg = await loadConfig(withToml(""));
  expect(providerFor("claude-sonnet-5-5", cfg.quota)).toBe("claude");
  expect(providerFor("gpt-5.6-terra", cfg.quota)).toBe("codex");
  expect(providerFor("gemini-3-pro", cfg.quota)).toBe("gemini");
  expect(providerFor("mistral-large", cfg.quota)).toBeNull();
});

test("tetos de assinatura seguem desligados sem config de budget", async () => {
  const cfg = await loadConfig(withToml(""));
  expect(cfg.budget.maxSubscriptionCalls).toEqual({ _default: 0 });
  const spend = new Spend();
  for (let i = 0; i < 500; i++) {
    const provider = providerFor(i % 2 ? "claude-sonnet-5-5" : "gpt-5.5", cfg.quota);
    if (provider) spend.bumpSubscription(provider);
  }
  expect(spend.subscriptionFor("claude")).toBe(250);
  expect(() => spend.check(cfg.budget)).not.toThrow();
  expect(() => spend.check(defaultBudget())).not.toThrow();
});
