import { expect, test } from "bun:test";
import {
  augmentProviderSystemPrompt,
  providerGuidanceFor,
} from "../../src/shim/provider-prompts.ts";

test("injeta orientação OpenAI em system string", () => {
  const out = String(augmentProviderSystemPrompt("claude-gateway-gpt-5.5", "base"));
  expect(out).toContain('provider="openai"');
  expect(out).toContain("tool schemas exactly");
  expect(out).toContain("base");
});

test("injeta orientação Gemini como bloco de texto", () => {
  const out = augmentProviderSystemPrompt("gemini-3-flash", [{ type: "text", text: "base" }]);
  expect(Array.isArray(out)).toBe(true);
  expect(JSON.stringify(out)).toContain('provider=\\"gemini\\"');
});

test("não altera Claude e não duplica orientação", () => {
  const base = "instrução Claude";
  expect(augmentProviderSystemPrompt("claude-sonnet-5", base)).toBe(base);
  const once = String(augmentProviderSystemPrompt("gpt-5.5", base));
  expect(augmentProviderSystemPrompt("gpt-5.5", once)).toBe(once);
});

test("modelos desconhecidos não recebem prompt inventado", () => {
  expect(providerGuidanceFor("nvidia-deepseek-ai/deepseek-v4-pro-0813")).toBeNull();
  expect(
    augmentProviderSystemPrompt("nvidia-deepseek-ai/deepseek-v4-pro-0813", undefined),
  ).toBeUndefined();
});
