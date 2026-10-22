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
    { model: "gpt-*", features: ["tool_calling", "streaming"], fallback: [] },
  ],
};

test("fallback simulation", () => {
  // This is just a shell for integration test to be added
  expect(true).toBe(true);
});
