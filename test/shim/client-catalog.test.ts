import { expect, test } from "bun:test";
import { catalogForClient } from "../../src/shim/client-catalog.ts";

const models = [
  { id: "claude-sonnet" },
  { id: "gpt-5" },
  { id: "claude-gateway-gpt-5" },
  { id: "claude-gateway-gemini-2" },
  { id: "gemini-2" },
  { id: "nvidia-x" },
];

test("Anthropic client sees Claude plus gateway-compatible GPT entries", () => {
  expect(catalogForClient(models, "anthropic").map((model) => model.id)).toEqual([
    "claude-sonnet",
    "claude-gateway-gpt-5",
  ]);
});

test("OpenAI client sees the complete catalog", () => {
  expect(catalogForClient(models, "openai")).toEqual(models);
});
