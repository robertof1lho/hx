import { expect, test } from "bun:test";
import type { Config } from "../../src/shim/config.ts";
import { resolveRoute } from "../../src/shim/routing.ts";

const config: Config = {
  upstream: {
    baseUrl: "",
    apiKeyEnv: "",
    autostart: { enabled: false, command: [], cwd: "", log: "", readyTimeoutMs: 0 },
  },
  server: { port: 0, host: "" },
  models: {},
  routes: [
    { model: "claude-*", features: ["tool_calling", "vision", "streaming"], fallback: [] },
    {
      model: "gpt-*",
      features: ["tool_calling", "streaming"],
      fallback: ["claude-vision", "gemini-vision"],
    },
    { model: "claude-vision", features: ["tool_calling", "vision", "streaming"], fallback: [] },
    { model: "gemini-vision", features: ["vision", "streaming"], fallback: [] },
  ],
};

test("keeps the requested model when it supports all required capabilities", () => {
  const features = { toolCalling: true, vision: false, streaming: true };
  expect(resolveRoute("gpt-4", features, config)).toBe("gpt-4");
});

test("selects the first configured fallback with all required capabilities", () => {
  const features = { toolCalling: true, vision: true, streaming: true };
  expect(resolveRoute("gpt-4", features, config)).toBe("claude-vision");
});

test("skips configured fallbacks that lack a required capability", () => {
  const features = { toolCalling: true, vision: true, streaming: true };
  const partiallyEligibleFallbacks = {
    ...config,
    routes: config.routes?.map((route) =>
      route.model === "gpt-*" ? { ...route, fallback: ["gemini-vision", "claude-vision"] } : route,
    ),
  };
  expect(resolveRoute("gpt-4", features, partiallyEligibleFallbacks)).toBe("claude-vision");
});

test("skips fallbacks blocked for tool calling", () => {
  const features = { toolCalling: true, vision: true, streaming: true };
  const blockedFirstFallback = {
    ...config,
    capabilities: { toolCalling: [], noToolCalling: ["claude-vision"] },
  };
  expect(resolveRoute("gpt-4", features, blockedFirstFallback)).toBe("gpt-4");
});

test("keeps the requested model when no fallback supports the request", () => {
  const features = { toolCalling: true, vision: true, streaming: true };
  const noEligibleFallback = {
    ...config,
    routes: config.routes?.map((route) =>
      route.model === "gpt-*" ? { ...route, fallback: ["gemini-vision"] } : route,
    ),
  };
  expect(resolveRoute("gpt-4", features, noEligibleFallback)).toBe("gpt-4");
});

test("keeps an unconfigured model unchanged", () => {
  const features = { toolCalling: true, vision: true, streaming: true };
  expect(resolveRoute("unknown-model", features, config)).toBe("unknown-model");
});
