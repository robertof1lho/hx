import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadWorkerPolicies, workersPolicyPath } from "../../src/workers/config.ts";

function projectWithWorkers(body: string): string {
  const root = mkdtempSync(join(tmpdir(), "hx-workers-"));
  mkdirSync(join(root, ".ai"));
  writeFileSync(join(root, ".ai/workers.toml"), body);
  return root;
}

test("loadWorkerPolicies lê uma política restritiva de code-writer", async () => {
  const workers = await loadWorkerPolicies(
    projectWithWorkers(`
[workers.code-writer]
base = "code-writer"
enabled = true
read_paths = ["src/**", "test/**"]
write_paths = ["src/**"]
tools = ["read_file", "write_file", "run_command"]
allow_commands = ["bun test"]
skills = ["tdd"]
network = ["loopback:8317"]
max_iterations = 12
`),
  );

  expect(workers["code-writer"]).toEqual({
    name: "code-writer",
    base: "code-writer",
    enabled: true,
    readPaths: ["src/**", "test/**"],
    writePaths: ["src/**"],
    tools: ["read_file", "write_file", "run_command"],
    allowCommands: ["bun test"],
    skills: ["tdd"],
    network: ["loopback:8317"],
    mounts: [],
    envAllowlist: [],
    maxIterations: 12,
    maxRetries: 0,
    budget: {},
  });
});

test("loadWorkerPolicies rejeita capacidade fora do perfil vanilla", async () => {
  await expect(
    loadWorkerPolicies(
      projectWithWorkers(`
[workers.reviewer]
base = "reviewer"
enabled = true
write_paths = ["src/**"]
`),
    ),
  ).rejects.toThrow("write_paths");
});

test("loadWorkerPolicies rejeita paths absolutos e que escapam do projeto", async () => {
  await expect(
    loadWorkerPolicies(
      projectWithWorkers(`
[workers.reader]
base = "reader"
enabled = true
read_paths = ["/etc/passwd"]
`),
    ),
  ).rejects.toThrow("path absoluto");

  await expect(
    loadWorkerPolicies(
      projectWithWorkers(`
[workers.reader]
base = "reader"
enabled = true
read_paths = ["../secret"]
`),
    ),
  ).rejects.toThrow("escapa");
});

test("loadWorkerPolicies falha sem .ai/workers.toml", async () => {
  const root = mkdtempSync(join(tmpdir(), "hx-workers-empty-"));
  await expect(loadWorkerPolicies(root)).rejects.toThrow(".ai/workers.toml");
});

test("loadWorkerPolicies prefere .hx/workers.toml (Fase 8c) e cai para .ai/", async () => {
  const root = projectWithWorkers('[workers.reader]\nbase = "reader"\n');
  expect(Object.keys(await loadWorkerPolicies(root))).toEqual(["reader"]);

  mkdirSync(join(root, ".hx"));
  writeFileSync(join(root, ".hx/workers.toml"), '[workers.reviewer]\nbase = "reviewer"\n');
  expect(workersPolicyPath(root)).toBe(join(root, ".hx/workers.toml"));
  expect(Object.keys(await loadWorkerPolicies(root))).toEqual(["reviewer"]);
});

test("workersPolicyPath é null sem nenhuma política", () => {
  expect(workersPolicyPath(mkdtempSync(join(tmpdir(), "hx-noworkers-")))).toBeNull();
});
