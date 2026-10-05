import { expect, test } from "bun:test";
import { resolveWorkerCapabilities } from "../../src/workers/capabilities.ts";
import type { WorkerPolicy } from "../../src/workers/config.ts";

const policy: WorkerPolicy = {
  name: "writer",
  base: "code-writer",
  enabled: true,
  readPaths: ["src/**", "test/**"],
  writePaths: ["src/**"],
  tools: ["read_file", "write_file", "run_command"],
  allowCommands: ["bun test"],
  skills: ["tdd"],
  network: ["loopback:8317"],
  networkAccess: "none",
  mounts: [],
  envAllowlist: [],
  maxIterations: 12,
  maxRetries: 0,
  budget: { usd: 5 },
};

test("resolveWorkerCapabilities restringe política com grant", () => {
  expect(
    resolveWorkerCapabilities(policy, {
      readPaths: ["src/billing/**"],
      writePaths: ["src/billing/**"],
      tools: ["read_file", "write_file"],
      maxIterations: 3,
      budget: { usd: 1 },
    }),
  ).toMatchObject({
    profile: "code-writer",
    readPaths: ["src/billing/**"],
    writePaths: ["src/billing/**"],
    tools: ["read_file", "write_file"],
    maxIterations: 3,
    budget: { usd: 1 },
  });
});

test("resolveWorkerCapabilities preserva política quando grant não restringe campo", () => {
  expect(resolveWorkerCapabilities(policy)).toMatchObject({
    tools: policy.tools,
    readPaths: policy.readPaths,
    maxIterations: 12,
  });
});

test("resolveWorkerCapabilities rejeita grant que amplia política", () => {
  expect(() => resolveWorkerCapabilities(policy, { writePaths: ["docs/**"] })).toThrow(
    "write_paths do grant excede a política do projeto",
  );
  expect(() => resolveWorkerCapabilities(policy, { tools: ["grep"] })).toThrow(
    "tools do grant excede a política do projeto",
  );
  expect(() => resolveWorkerCapabilities(policy, { budget: { usd: 6 } })).toThrow(
    "budget do grant excede a política do projeto",
  );
});

test("resolveWorkerCapabilities falha com interseção vazia de ferramentas", () => {
  expect(() => resolveWorkerCapabilities(policy, { tools: [] })).toThrow(
    "interseção vazia de tools",
  );
});
