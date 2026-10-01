import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventLog } from "../../src/kernel/events.ts";
import { JailOperations } from "../../src/operations/jail.ts";
import type { AgentProfile } from "../../src/subagents/profiles.ts";
import type { ToolRegistry } from "../../src/tools/registry.ts";
import { runWorker } from "../../src/workers/runner.ts";

const profile: AgentProfile = {
  name: "main",
  description: "",
  model: null,
  tools: [],
  systemPrompt: "",
  maxIterations: 5,
  runtime: "model",
  eagerSkills: [],
};

function setup() {
  const root = mkdtempSync(join(tmpdir(), "hx-worker-runner-"));
  mkdirSync(join(root, ".ai"));
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src", "allowed.ts"), "export const ok = true;\n");
  writeFileSync(
    join(root, ".ai", "workers.toml"),
    `
[workers.reader]
base = "reader"
read_paths = ["src/**"]
tools = ["read_file"]
`,
  );
  const runDir = join(root, ".hx", "runs", "test");
  return { root, runDir, log: new EventLog(runDir, { echo: false }) };
}

test("runWorker media resposta permitida e nega escalonamento", async () => {
  const { root, runDir, log } = setup();
  let names: string[] = [];
  let response = "";
  await runWorker(
    "reader",
    { task: "x" },
    {
      root,
      ops: {
        root,
        exists: () => false,
        isDir: () => false,
        readText: () => "",
        writeText: () => {},
        listEntries: () => [],
        run: async () => ({ exitCode: 0, stdout: "", stderr: "", timedOut: false }),
      },
      log,
      profiles: { main: profile },
      skills: {},
      skillsTools: [],
      sandboxFor: (ops) => ops,
      extraContext: "",
      runnerFor: () => ({
        run: async (_profile: AgentProfile, registry: ToolRegistry) => {
          names = registry.names();
          const allowed = await registry.call("request_orchestrator", {
            kind: "context.read_file",
            path: "src/allowed.ts",
            reason: "preciso analisar",
          });
          response = await registry.call("request_orchestrator", {
            kind: "capability.path",
            access: "write",
            path: "src/allowed.ts",
            reason: "preciso editar",
          });
          expect(allowed).toContain('"status":"provided"');
          return { ok: true, output: "", iterations: 1, reason: "completed" };
        },
      }),
    },
  );
  expect(names).toEqual(["read_file", "request_orchestrator"]);
  expect(response).toContain('"status":"denied"');
  const events = readFileSync(join(runDir, "events.jsonl"), "utf8");
  expect(events).toContain('"kind":"worker_spawned"');
  expect(events).toContain('"kind":"worker_message_requested"');
  expect(events).toContain('"kind":"orchestrator_message_responded"');
  expect(events).toContain('"kind":"worker_capability_denied"');
  expect(events).toContain('"kind":"worker_completed"');
});

test("runWorker falha fechado quando a política pede rede não representável pelo ai-jail", async () => {
  const { root, log } = setup();
  writeFileSync(
    join(root, ".ai", "workers.toml"),
    `
[workers.researcher]
base = "researcher"
read_paths = ["src/**"]
tools = ["read_file"]
network = ["loopback:8317"]
`,
  );
  await expect(
    runWorker(
      "researcher",
      { task: "x" },
      {
        root,
        ops: new JailOperations(root),
        log,
        profiles: { main: profile },
        skills: {},
        skillsTools: [],
        extraContext: "",
        runnerFor: () => ({ run: async () => profile as never }),
      },
    ),
  ).rejects.toThrow(/só suporta --network irrestrito/);
});
