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

// SPEC-0017 C10: `lsp_*` segue a mesma interseção vanilla ∩ projeto ∩ grant de qualquer ferramenta.
test("C10: lsp_definition só chega ao worker na interseção vanilla ∩ política ∩ grant", () => {
  const withLsp: WorkerPolicy = { ...policy, tools: [...policy.tools, "lsp_definition"] };
  // nas três camadas
  expect(resolveWorkerCapabilities(withLsp).tools).toContain("lsp_definition");
  expect(
    resolveWorkerCapabilities(withLsp, { tools: ["read_file", "lsp_definition"] }).tools,
  ).toEqual(["read_file", "lsp_definition"]);
  // fora da política do projeto: não chega, e o grant não a amplia
  expect(resolveWorkerCapabilities(policy).tools).not.toContain("lsp_definition");
  expect(() => resolveWorkerCapabilities(policy, { tools: ["lsp_definition"] })).toThrow(
    "tools do grant excede a política do projeto",
  );
  // fora do grant: o grant restringe
  expect(resolveWorkerCapabilities(withLsp, { tools: ["read_file"] }).tools).toEqual(["read_file"]);
  // fora do vanilla (o curador não navega código): a interseção a remove
  const curator: WorkerPolicy = {
    ...withLsp,
    name: "wiki-curator",
    base: "curator",
    allowCommands: [],
    skills: [],
    network: [],
    maxIterations: 10,
  };
  expect(resolveWorkerCapabilities(curator).tools).not.toContain("lsp_definition");
});
