// Critérios de aceite F28–F37 da SPEC-0011 que não tinham teste dedicado.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import { EventLog } from "../../src/kernel/events.ts";
import type { AgentResult } from "../../src/kernel/loop.ts";
import { JailOperations } from "../../src/operations/jail.ts";
import { LocalOperations, type Operations } from "../../src/operations/local.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";
import type { AgentProfile } from "../../src/subagents/profiles.ts";
import type { ToolRegistry } from "../../src/tools/registry.ts";
import { resolveWorkerCapabilities } from "../../src/workers/capabilities.ts";
import { type WorkerPolicy, loadWorkerPolicies } from "../../src/workers/config.ts";
import { VANILLA_WORKER_PROFILES } from "../../src/workers/profiles.ts";
import { type WorkerRunnerDeps, runWorker, workerOperations } from "../../src/workers/runner.ts";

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

const DONE: AgentResult = { ok: true, output: "", iterations: 1, reason: "completed" };

const fakeOps = (root: string): Operations => ({
  root,
  exists: () => false,
  isDir: () => false,
  readText: () => "",
  writeText: () => {},
  listEntries: () => [],
  run: async () => ({ exitCode: 0, stdout: "", stderr: "", timedOut: false }),
});

function project(workers: string) {
  const root = mkdtempSync(join(tmpdir(), "hx-worker-acc-"));
  mkdirSync(join(root, ".ai"));
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, ".ai", "workers.toml"), workers);
  const runDir = join(root, ".hx", "runs", "acc");
  return { root, runDir, log: new EventLog(runDir, { echo: false }) };
}

const READER = `
[workers.reader]
base = "reader"
read_paths = ["src/**"]
tools = ["read_file"]
`;

// Sem `sandboxFor`, o backend fake não é jail e o worker falharia fechado (F31);
// os testes de mediação/eventos injetam o próprio fake como "sandbox".
function deps(
  root: string,
  log: EventLog,
  run: WorkerRunnerDeps["runnerFor"],
  extra: Partial<WorkerRunnerDeps> = {},
): WorkerRunnerDeps {
  return {
    root,
    ops: fakeOps(root),
    log,
    profiles: { main: profile },
    skills: {},
    skillsTools: [],
    extraContext: "",
    runnerFor: run,
    retryDelayMs: 0,
    sandboxFor: (ops) => ops,
    ...extra,
  };
}

const events = (runDir: string): Record<string, unknown>[] =>
  readFileSync(join(runDir, "events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as Record<string, unknown>);

// ---------- F28 ----------
test("F28: perfil vanilla declara teto de orçamento e campos delegáveis", () => {
  for (const vanilla of Object.values(VANILLA_WORKER_PROFILES)) {
    expect(Object.keys(vanilla.capabilities.budget).length).toBeGreaterThan(0);
    expect(vanilla.capabilities.delegable.length).toBeGreaterThan(0);
  }
  expect(VANILLA_WORKER_PROFILES.reader?.capabilities.delegable).not.toContain("writePaths");
});

test("F28: projeto não amplia o orçamento do perfil vanilla", async () => {
  const { root } = project(`
[workers.reader]
base = "reader"
tools = ["read_file"]
budget = { usd = 1000 }
`);
  await expect(loadWorkerPolicies(root)).rejects.toThrow(/budget/);
});

test("F28: grant só especializa campos delegáveis pelo perfil vanilla", () => {
  const policy: WorkerPolicy = {
    name: "reader",
    base: "reader",
    enabled: true,
    readPaths: ["src/**"],
    writePaths: [],
    tools: ["read_file"],
    allowCommands: [],
    skills: [],
    network: [],
    networkAccess: "none",
    mounts: [],
    envAllowlist: [],
    maxIterations: 5,
    maxRetries: 0,
    budget: {},
  };
  expect(() => resolveWorkerCapabilities(policy, { envAllowlist: [] })).toThrow(/delegável/);
  expect(resolveWorkerCapabilities(policy, { readPaths: ["src/a/**"] }).readPaths).toEqual([
    "src/a/**",
  ]);
});

// ---------- F29 ----------
test("F29: política inválida impede o spawn antes de chamar o runner", async () => {
  const { root, log } = project(`
[workers.reader]
base = "reader"
tools = ["write_file"]
`);
  let called = false;
  await expect(
    runWorker(
      "reader",
      { task: "x" },
      deps(root, log, () => ({
        run: async () => {
          called = true;
          return DONE;
        },
      })),
    ),
  ).rejects.toThrow(/tools/);
  expect(called).toBe(false);
});

test("F29: Orchestrator valida .ai/workers.toml no startup do run", async () => {
  const root = mkdtempSync(join(tmpdir(), "hx-worker-startup-"));
  mkdirSync(join(root, ".ai", "agents"), { recursive: true });
  writeFileSync(
    join(root, ".ai", "agents", "main.md"),
    "---\nname: main\ndescription: d\n---\np\n",
  );
  writeFileSync(join(root, ".ai", "workers.toml"), '[workers.x]\nbase = "inexistente"\n');
  writeFileSync(
    join(root, "config.toml"),
    '[operations]\nbackend = "local"\n[models]\nmain = "fake/m"\n[validation]\n',
  );
  const orch = new Orchestrator(await loadConfig(root), { echo: false });
  let llmCalls = 0;
  orch.llm = {
    complete: async () => {
      llmCalls++;
      throw new Error("não deveria chamar o modelo");
    },
  } as never;
  orch.rebuildRegistry();
  await expect(orch.run("tarefa")).rejects.toThrow(/perfil vanilla desconhecido/);
  expect(llmCalls).toBe(0);
});

// ---------- F31 ----------
test("F31: worker em backend local roda dentro de ai-jail derivado da capacidade", () => {
  const ops = workerOperations(new LocalOperations("/app"), {
    readPaths: ["src/**"],
    writePaths: [],
    mounts: [],
    envAllowlist: ["CI"],
    network: [],
  });
  expect(ops).toBeInstanceOf(JailOperations);
  const argv = (ops as JailOperations).jailArgv("true");
  // sem --lockdown (ele descarta --map/--rw-map): o jail é por caminho e o resto é explícito
  expect(argv).not.toContain("--lockdown");
  for (const flag of ["--no-network", "--no-inherit-env", "--no-save-config", "--seccomp"]) {
    expect(argv).toContain(flag);
  }
  expect(argv[argv.indexOf("--map") + 1]).toBe("/app/src");
  expect(argv[argv.indexOf("--env") + 1]).toBe("CI");
  expect(argv).not.toContain("--rw-map");
  expect(argv.slice(-3)).toEqual(["sh", "-c", "true"]);
});

test("F31: todo worker do catálogo do repo obtém um jail válido", async () => {
  const root = join(import.meta.dir, "..", "..");
  const policies = await loadWorkerPolicies(root);
  expect(Object.keys(policies).length).toBeGreaterThan(0);
  for (const policy of Object.values(policies)) {
    const cap = resolveWorkerCapabilities(policy);
    expect(workerOperations(new LocalOperations(root), cap)).toBeInstanceOf(JailOperations);
  }
});

test("F31: backend sem jail aplicável falha fechado para workers", () => {
  expect(() =>
    workerOperations(fakeOps("/remoto"), {
      readPaths: [],
      writePaths: [],
      mounts: [],
      envAllowlist: [],
      network: [],
    }),
  ).toThrow(/sandbox/);
});

test("F31: rede não representável pelo ai-jail falha fechado também no backend local", () => {
  expect(() =>
    workerOperations(new LocalOperations("/app"), {
      readPaths: [],
      writePaths: [],
      mounts: [],
      envAllowlist: [],
      network: ["loopback:8317"],
    }),
  ).toThrow(/network/);
});

test("F31: processo do jail só recebe do pai as variáveis permitidas", () => {
  process.env.HX_TEST_SEGREDO = "valor-super-secreto";
  process.env.HX_TEST_PERMITIDA = "ok";
  try {
    const ops = new JailOperations("/app").forWorker({
      readPaths: [],
      writePaths: [],
      mounts: [],
      envAllowlist: ["HX_TEST_PERMITIDA"],
    });
    const env = ops.spawnEnv();
    expect(env.HX_TEST_SEGREDO).toBeUndefined();
    expect(env.HX_TEST_PERMITIDA).toBe("ok");
    expect(env.PATH).toBe(process.env.PATH);
  } finally {
    Reflect.deleteProperty(process.env, "HX_TEST_SEGREDO");
    Reflect.deleteProperty(process.env, "HX_TEST_PERMITIDA");
  }
});

test("F31: ferramentas do worker não leem nem escrevem fora dos paths efetivos", async () => {
  const { root, log } = project(`
[workers.cw]
base = "code-writer"
read_paths = ["src/**"]
write_paths = ["src/**"]
tools = ["read_file", "write_file"]
`);
  writeFileSync(join(root, "segredo.txt"), "nao-vaze");
  const out: string[] = [];
  await runWorker(
    "cw",
    { task: "x" },
    deps(
      root,
      log,
      () => ({
        run: async (_p: AgentProfile, reg: ToolRegistry) => {
          out.push(await reg.call("read_file", { path: "segredo.txt" }));
          out.push(await reg.call("write_file", { path: "fora.txt", content: "x" }));
          return DONE;
        },
      }),
      { ops: new LocalOperations(root), sandboxFor: () => new LocalOperations(root) },
    ),
  );
  expect(out[0]).not.toContain("nao-vaze");
  expect(out[0]).toMatch(/not granted/);
  expect(out[1]).toMatch(/not granted/);
});

test("F31: runtime fora do loop do hx (claude_agent) não ganha worker sem sandbox", async () => {
  const { root, log } = project(READER);
  let called = false;
  await expect(
    runWorker(
      "reader",
      { task: "x" },
      deps(
        root,
        log,
        () => ({
          run: async () => {
            called = true;
            return DONE;
          },
        }),
        { profiles: { main: { ...profile, runtime: "claude_agent" } } },
      ),
    ),
  ).rejects.toThrow(/runtime/);
  expect(called).toBe(false);
});

// ---------- F32 / F33 ----------
test("F32: pedido fora do schema é negado e não há ferramenta de elevação", async () => {
  const { root, runDir, log } = project(READER);
  const out: string[] = [];
  let names: string[] = [];
  await runWorker(
    "reader",
    { task: "x" },
    deps(root, log, () => ({
      run: async (_p: AgentProfile, reg: ToolRegistry) => {
        names = reg.names();
        out.push(await reg.call("request_orchestrator", { kind: "sudo", reason: "quero" }));
        out.push(
          await reg.call("request_orchestrator", { kind: "context.read_file", path: "src/a" }),
        );
        out.push(
          await reg.call("request_orchestrator", {
            kind: "capability.network",
            target: "example.com:443",
            reason: "baixar",
          }),
        );
        return DONE;
      },
    })),
  );
  expect(names).toEqual(["read_file", "request_orchestrator"]);
  expect(JSON.parse(out[0] ?? "{}").status).toBe("denied");
  // Fora do schema (sem `reason`): o registry rejeita antes de chegar ao Orchestrator.
  expect(out[1]).toMatch(/^ERROR:/);
  expect(JSON.parse(out[2] ?? "{}").status).toBe("denied");
  const denied = events(runDir).filter((e) => e.kind === "worker_capability_denied");
  expect(denied.map((e) => e.requestKind)).toEqual(["invalid", "capability.network"]);
});

test("F33: contexto adicional volta truncado e ampliação exige novo worker", async () => {
  const { root, log } = project(READER);
  writeFileSync(join(root, "src", "grande.ts"), "a".repeat(50_000));
  const out: string[] = [];
  await runWorker(
    "reader",
    { task: "x" },
    deps(root, log, () => ({
      run: async (_p: AgentProfile, reg: ToolRegistry) => {
        out.push(
          await reg.call("request_orchestrator", {
            kind: "context.read_file",
            path: "src/grande.ts",
            reason: "contexto",
          }),
        );
        out.push(
          await reg.call("request_orchestrator", {
            kind: "context.read_file",
            path: ".ai/workers.toml",
            reason: "fora",
          }),
        );
        out.push(
          await reg.call("request_orchestrator", {
            kind: "capability.path",
            access: "read",
            path: ".ai/**",
            reason: "ampliar",
          }),
        );
        return DONE;
      },
    })),
  );
  const first = JSON.parse(out[0] ?? "{}");
  expect(first.status).toBe("provided");
  expect(first.truncated).toBe(true);
  expect(first.content.length).toBe(40_000);
  expect(JSON.parse(out[1] ?? "{}").status).toBe("denied");
  expect(JSON.parse(out[2] ?? "{}").reason).toMatch(/worker to be restarted/);
});

// ---------- F34 / F36 ----------
test("F34: cada turno do worker emite worker_iteration com uso", async () => {
  const { root, runDir, log } = project(READER);
  await runWorker(
    "reader",
    { task: "x" },
    deps(root, log, (p) => ({
      run: async () => {
        log.emit("llm_call", { agent: p.name, iteration: 1, inTokens: 10, outTokens: 2, usd: 0.1 });
        log.emit("llm_call", { agent: "outro", iteration: 1, inTokens: 1, outTokens: 1, usd: 0 });
        return DONE;
      },
    })),
  );
  const it = events(runDir).filter((e) => e.kind === "worker_iteration");
  expect(it).toHaveLength(1);
  expect(it[0]).toMatchObject({ iteration: 1, usage: { inTokens: 10, outTokens: 2, usd: 0.1 } });
  expect(typeof it[0]?.workerId).toBe("string");
});

const RETRY = (n: number) => `
[workers.reader]
base = "reader"
read_paths = ["src/**"]
tools = ["read_file"]
max_retries = ${n}
`;

test("F34/F36: erro transitório gera retry único com eventos falha→retry→conclusão", async () => {
  const { root, runDir, log } = project(RETRY(1));
  let calls = 0;
  await runWorker(
    "reader",
    { task: "x" },
    deps(root, log, () => ({
      run: async () => {
        calls++;
        if (calls === 1) throw new Error("ETIMEDOUT no proxy");
        return DONE;
      },
    })),
  );
  expect(calls).toBe(2);
  const all = events(runDir);
  const kinds = all.map((e) => e.kind);
  expect(kinds).toContain("worker_failed");
  expect(kinds).toContain("worker_retry_scheduled");
  expect(kinds.at(-1)).toBe("worker_completed");
  const retry = all.find((e) => e.kind === "worker_retry_scheduled");
  expect(retry).toMatchObject({ attempt: 2, delayMs: 0 });
  expect(typeof retry?.cause).toBe("string");
});

test("F36: erro não retryable não recebe retry", async () => {
  const { root, runDir, log } = project(RETRY(1));
  let calls = 0;
  await expect(
    runWorker(
      "reader",
      { task: "x" },
      deps(root, log, () => ({
        run: async () => {
          calls++;
          throw new Error("teste falhou");
        },
      })),
    ),
  ).rejects.toThrow("teste falhou");
  expect(calls).toBe(1);
  expect(events(runDir).find((e) => e.kind === "worker_failed")?.retryable).toBe(false);
});

test("F36: max_retries = 0 do perfil bloqueia retry mesmo de erro transitório", async () => {
  const { root, log } = project(RETRY(0));
  let calls = 0;
  await expect(
    runWorker(
      "reader",
      { task: "x" },
      deps(root, log, () => ({
        run: async () => {
          calls++;
          throw new Error("timeout");
        },
      })),
    ),
  ).rejects.toThrow("timeout");
  expect(calls).toBe(1);
});

// ---------- F35 ----------
test("F35: eventos do worker não serializam valores de ambiente nem I/O longo", async () => {
  process.env.HX_TEST_TOKEN = "tok-abcdef0123456789";
  try {
    const { root, runDir, log } = project(RETRY(0));
    writeFileSync(join(root, "src", "a.ts"), "conteudo-sensivel-do-arquivo");
    await expect(
      runWorker(
        "reader",
        { task: `use tok-abcdef0123456789 ${"x".repeat(5000)}` },
        deps(root, log, () => ({
          run: async (_p: AgentProfile, reg: ToolRegistry) => {
            await reg.call("request_orchestrator", {
              kind: "context.search",
              query: "tok-abcdef0123456789",
              reason: "achar tok-abcdef0123456789",
            });
            await reg.call("request_orchestrator", {
              kind: "context.read_file",
              path: "src/a.ts",
              reason: "ler",
            });
            throw new Error("falhou com tok-abcdef0123456789");
          },
        })),
      ),
    ).rejects.toThrow();
    const raw = readFileSync(join(runDir, "events.jsonl"), "utf8");
    expect(raw).not.toContain("tok-abcdef0123456789");
    expect(raw).not.toContain("conteudo-sensivel-do-arquivo");
    expect(raw).not.toContain("x".repeat(1000));
  } finally {
    Reflect.deleteProperty(process.env, "HX_TEST_TOKEN");
  }
});
