// paridade: reference/tests/test_quota.py
import { expect, test } from "bun:test";
import { providerFor as providerForViaLlm } from "../../src/kernel/llm.ts";
import { providerFor } from "../../src/kernel/quota.ts";

test("providerFor: primeiro glob que casa vence, na ordem do objeto", () => {
  const q = { "gpt-*": "codex", "claude-*": "claude", "*": "fallback" };
  expect(providerFor("gpt-5.5", q)).toBe("codex");
  expect(providerFor("claude-sonnet-5", q)).toBe("claude");
  expect(providerFor("mistral-large", q)).toBe("fallback");
});

test("providerFor: com padrões que colidem, o primeiro na ordem do objeto vence", () => {
  expect(providerFor("gpt-5.5", { "gpt-5.5": "exato", "gpt-*": "curinga" })).toBe("exato");
  expect(providerFor("gpt-5.5", { "gpt-*": "curinga", "gpt-5.5": "exato" })).toBe("curinga");
});

test("providerFor: sem match → null; mapa vazio → null", () => {
  expect(providerFor("gpt-5.5", { "claude-*": "claude" })).toBeNull();
  expect(providerFor("gpt-5.5", {})).toBeNull();
});

test("llm.ts continua re-exportando providerFor (compat da Fase 1)", () => {
  expect(providerForViaLlm).toBe(providerFor);
});
