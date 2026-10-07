import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventLog } from "../../src/kernel/events.ts";
import { JailOperations } from "../../src/operations/jail.ts";
import { LocalOperations } from "../../src/operations/local.ts";
import type { AgentProfile } from "../../src/subagents/profiles.ts";
import type { ToolRegistry } from "../../src/tools/registry.ts";
import { runWorker, workerOperations } from "../../src/workers/runner.ts";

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

// ---------- SPEC-0013 Q38 ----------
const NO_CAPS = { readPaths: [], writePaths: [], mounts: [], envAllowlist: [] };

test("Q38.1: workerOperations aceita host da allowlist e rejeita entrada inválida ou loopback", () => {
  const ok = workerOperations(new LocalOperations("/app"), {
    ...NO_CAPS,
    network: ["registry.npmjs.org"],
  });
  expect(ok).toBeInstanceOf(JailOperations);
  // O jail do worker segue sem rede direta, mesmo com allowlist.
  expect((ok as JailOperations).jailArgv("true")).toContain("--no-network");
  for (const bad of ["*.npmjs.org", "https://registry.npmjs.org", "127.0.0.1"]) {
    expect(() =>
      workerOperations(new LocalOperations("/app"), { ...NO_CAPS, network: [bad] }),
    ).toThrow(/rede inválida/);
  }
  expect(() =>
    workerOperations(new LocalOperations("/app"), { ...NO_CAPS, network: ["loopback:8317"] }),
  ).toThrow(/só suporta --network irrestrito/);
});

test("Q38.2: runWorker repassa a negação do sandbox como evento network_denied", async () => {
  const { root, runDir, log } = setup();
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
  await runWorker(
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
      sandboxFor: (ops, _cap, hooks) => {
        hooks?.onNetworkDenied?.({ host: "evil.example", port: 443, reason: "host_not_allowed" });
        return ops;
      },
      runnerFor: () => ({
        run: async () => ({ ok: true, output: "", iterations: 1, reason: "completed" }),
      }),
    },
  );
  const lines = readFileSync(join(runDir, "events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as Record<string, unknown>);
  const denied = lines.filter((e) => e.kind === "network_denied");
  expect(denied.length).toBe(1);
  expect(denied[0]).toMatchObject({
    phase: "worker",
    profile: "researcher",
    host: "evil.example",
    port: 443,
    reason: "host_not_allowed",
  });
  expect(typeof denied[0]?.workerId).toBe("string");
});

test.skipIf(!Bun.which("ai-jail") || !Bun.which("curl"))(
  "Q38.2: workerOperations com ai-jail real nega host fora da allowlist e reporta",
  async () => {
    const root = mkdtempSync(join(tmpdir(), "hx-worker-net-"));
    const denied: { host: string; reason: string }[] = [];
    const ops = workerOperations(
      new LocalOperations(root),
      { ...NO_CAPS, network: ["registry.npmjs.org"] },
      { onNetworkDenied: (d) => denied.push({ host: d.host, reason: d.reason }) },
    );
    const r = await ops.run("curl -sS --max-time 5 https://example.com/", 30);
    expect(r.exitCode).not.toBe(0);
    expect(denied).toEqual([{ host: "example.com", reason: "host_not_allowed" }]);
  },
  30_000,
);

// NET: worker com `network = "open"` recebe web_fetch/web_search (no processo do hx, com
// `workerId` no evento); sem ela, as ferramentas nem existem no registry do worker.
test("NET.3: só worker com network open recebe as ferramentas de internet", async () => {
  const { root, log } = setup();
  writeFileSync(
    join(root, ".ai", "workers.toml"),
    `
[workers.researcher]
base = "researcher"
network = "open"
read_paths = ["src/**"]
tools = ["read_file", "web_fetch", "web_search"]

[workers.reader]
base = "reader"
read_paths = ["src/**"]
tools = ["read_file"]
`,
  );
  const seen: Record<string, string[]> = {};
  let blocked = "";
  const deps = (name: string) => ({
    root,
    ops: new LocalOperations(root),
    log,
    profiles: { main: profile },
    skills: {},
    skillsTools: [],
    sandboxFor: (ops: Parameters<typeof workerOperations>[0]) => ops,
    extraContext: "",
    web: { resolve: async () => ["10.0.0.1"] },
    runnerFor: () => ({
      run: async (_p: AgentProfile, registry: ToolRegistry) => {
        seen[name] = registry.names();
        if (registry.get("web_fetch"))
          blocked = await registry.call("web_fetch", { url: "http://intra.example/" });
        return { ok: true, output: "", iterations: 1, reason: "completed" };
      },
    }),
  });
  await runWorker("researcher", { task: "x" }, deps("researcher"));
  await runWorker("reader", { task: "x" }, deps("reader"));
  expect(seen.researcher).toContain("web_fetch");
  expect(seen.researcher).toContain("web_search");
  expect(seen.reader).not.toContain("web_fetch");
  expect(seen.reader).not.toContain("web_search");
  expect(blocked).toMatch(/^BLOCKED: /);
  const events = readFileSync(log.path, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  const web = events.find((e: { kind: string }) => e.kind === "web_access");
  expect(web).toMatchObject({ tool: "web_fetch", outcome: "blocked", profile: "researcher" });
  expect(typeof web.workerId).toBe("string");
  const spawned = events.find(
    (e: { kind: string; name?: string }) => e.kind === "worker_spawned" && e.name === "researcher",
  );
  expect(spawned.capabilitySummary.networkAccess).toBe("open");
});

// SPEC-0017 C10: `lsp_*` concedida chega ao worker contra o servidor do run, com o escopo de
// leitura do worker; sem `[[lsp.servers]]` a concessão sai em vez de derrubar o worker.
test("runWorker entrega lsp_* concedida, presa ao read_paths do worker", async () => {
  const { LspHub } = await import("../../src/lsp/client.ts");
  const { root, log } = setup();
  writeFileSync(join(root, "fora.ts"), "x\n");
  writeFileSync(
    join(root, ".ai", "workers.toml"),
    `
[workers.reader]
base = "reader"
read_paths = ["src/**"]
tools = ["read_file", "lsp_definition"]
`,
  );
  const fake = join(import.meta.dir, "../fixtures/lsp/fake-lsp-server.ts");
  const hub = new LspHub(
    [
      {
        name: "ts",
        command: process.execPath,
        args: [fake],
        env: {},
        languages: [".ts"],
        timeoutS: 5,
      },
    ],
    { log, root },
  );
  const seen: { names: string[]; inside: string; outside: string }[] = [];
  const deps = (lsp?: InstanceType<typeof LspHub>) => ({
    root,
    ops: new LocalOperations(root),
    log,
    profiles: { main: profile },
    skills: {},
    skillsTools: [],
    ...(lsp ? { lsp } : {}),
    sandboxFor: (ops: LocalOperations) => ops,
    extraContext: "",
    runnerFor: () => ({
      run: async (_p: AgentProfile, registry: ToolRegistry) => {
        const names = registry.names();
        const has = names.includes("lsp_definition");
        seen.push({
          names,
          inside: has
            ? await registry.call("lsp_definition", { file: "src/allowed.ts", line: 1, column: 14 })
            : "",
          outside: has
            ? await registry.call("lsp_definition", { file: "fora.ts", line: 1, column: 1 })
            : "",
        });
        return { ok: true, output: "", iterations: 1, reason: "completed" as const };
      },
    }),
  });
  try {
    await runWorker("reader", { task: "x" }, deps(hub));
    await runWorker("reader", { task: "x" }, deps());
  } finally {
    hub.dispose();
  }
  expect(seen[0]?.names).toEqual(["lsp_definition", "read_file", "request_orchestrator"]);
  expect(seen[0]?.inside).toContain("src/def.ts:10:5");
  expect(seen[0]?.outside).toStartWith("ERROR: lsp_definition: path not granted for read");
  expect(seen[1]?.names).toEqual(["read_file", "request_orchestrator"]);
});
