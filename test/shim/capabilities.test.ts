import { expect, test } from "bun:test";
import {
  capabilitiesOf,
  requiresToolCalling,
  toolCallingCapable,
} from "../../src/shim/capabilities.ts";

test("capabilitiesOf resolve família + override", () => {
  const caps = capabilitiesOf("claude-3-opus");
  expect(caps.toolCalling).toBe(true);

  // Sem override nem config, deepseek cairia em 'other' (toolCalling: false)
  const deepseek = capabilitiesOf("deepseek-v4");
  expect(deepseek.toolCalling).toBe(false);
});

test("toolCallingCapable respeita blocklist", () => {
  const config = { toolCalling: [], noToolCalling: ["deepseek-*"] };
  expect(toolCallingCapable("deepseek-v4-flash", config)).toBe(false);
  expect(toolCallingCapable("claude-3", config)).toBe(true); // padrão anthropic
});

test("requiresToolCalling detecta dependências", () => {
  expect(requiresToolCalling({ tools: [{ name: "x" }] })).toBe(true);
  expect(requiresToolCalling({ tool_choice: "auto" })).toBe(true);
  expect(
    requiresToolCalling({
      messages: [
        { role: "user", content: [{ type: "tool_result", tool_use_id: "1", content: "ok" }] },
      ],
    }),
  ).toBe(true);
  expect(requiresToolCalling({ messages: [{ role: "user", content: "oi" }] })).toBe(false);
});
