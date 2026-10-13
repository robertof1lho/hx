// SPEC-0014 R6 (D7): `[workers] unsandboxed_shell = true` na config do projeto deixa o worker
// com `run_command` rodar sem ai-jail (shell no backend do run), emite `unsandboxed_workers` e
// marca o report; sem a chave, segue falhando fechado com WorkerSetupError.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import { EventLog } from "../../src/kernel/events.ts";
import type { LLMReply } from "../../src/kernel/llm.ts";
import { LocalOperations, type RunResult } from "../../src/operations/local.ts";
import { withPipestatus } from "../../src/operations/pipestatus.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";
import type { AgentProfile } from "../../src/subagents/profiles.ts";
import type { ToolRegistry } from "../../src/tools/registry.ts";
import {
  UNSANDBOXED_WORKERS,
  loadWorkerPolicies,
  unsandboxedShellEnabled,
} from "../../src/workers/config.ts";
import {
  type WorkerRunnerDeps,
  WorkerSetupError,
  prepareRunStart,
  runWorker,
} from "../../src/workers/runner.ts";
import type { Workflow } from "../../src/workflows/types.ts";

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

const SHELL_WORKER = (extra = "") => `
[workers.cw]
base = "code-writer"
read_paths = ["src/**"]
tools = ["read_file", "run_command"]
allow_commands = ["bun test"]
${extra}
`;

/** Backend do run que registra os comandos (o shell sem jail cai aqui). */
class RecordingOps extends LocalOperations {
  readonly commands: string[] = [];
  override async run(cmd: string): Promise<RunResult> {
    this.commands.push(cmd);
    return { exitCode: 0, stdout: "ok-no-backend", stderr: "", timedOut: false };
  }
}

function project(workers: string, config?: { root?: string; hx?: string }) {
  const root = mkdtempSync(join(tmpdir(), "hx-r6-"));
  for (const d of [".ai", ".hx", "src"]) mkdirSync(join(root, d));
  writeFileSync(join(root, ".ai", "workers.toml"), workers);
  writeFileSync(join(root, "src", "a.ts"), "export const a = 1;\n");
  if (config?.root !== undefined) writeFileSync(join(root, "config.toml"), config.root);
  if (config?.hx !== undefined) writeFileSync(join(root, ".hx", "config.toml"), config.hx);
  const runDir = join(root, ".hx", "runs", "r6");
  return { root, runDir, log: new EventLog(runDir, { echo: false }) };
}

const events = (runDir: string) =>
  readFileSync(join(runDir, "events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as Record<string, unknown>);

function deps(root: string, log: EventLog, ops: LocalOperations, out: Record<string, string>) {
  return {
    root,
    ops,
    log,
    profiles: { main: profile },
    skills: {},
    skillsTools: [],
    extraContext: "",
    retryDelayMs: 0,
    runnerFor: () => ({
      run: async (_p: AgentProfile, reg: ToolRegistry) => {
        out.names = reg.names().join(",");
        out.cmd = await reg.call("run_command", { command: "bun test" });
        return { ok: true, output: "", iterations: 1, reason: "completed" };
      },
    }),
  } satisfies WorkerRunnerDeps;
}

// Sem ai-jail no PATH: o caso real (Windows, máquina sem o binário).
let savedPath: string | undefined;
beforeEach(() => {
  savedPath = process.env.PATH;
  process.env.PATH = "/nonexistent";
});
afterEach(() => {
  process.env.PATH = savedPath;
});

const ON = "[workers]\nunsandboxed_shell = true\n";

test("R6: com o opt-in, worker com run_command roda sem ai-jail e emite unsandboxed_workers", async () => {
  const { root, runDir, log } = project(SHELL_WORKER(), { root: ON });
  const ops = new RecordingOps(root);
  const out: Record<string, string> = {};
  const result = await runWorker("cw", { task: "x" }, deps(root, log, ops, out));
  expect(result.ok).toBe(true);
  expect(out.names).toContain("run_command");
  expect(out.cmd).toContain("ok-no-backend");
  expect(ops.commands).toContain(withPipestatus("bun test")); // o shell rodou no backend do run, sem jail
  const evs = events(runDir);
  const marked = evs.find((e) => e.kind === UNSANDBOXED_WORKERS);
  expect(marked).toMatchObject({ name: "cw", shell: true, phase: "worker" });
  const spawned = evs.find((e) => e.kind === "worker_spawned") as {
    capabilitySummary: { jail: boolean; unsandboxed?: boolean };
  };
  expect(spawned.capabilitySummary.jail).toBe(false);
  expect(spawned.capabilitySummary.unsandboxed).toBe(true);
});

test("R6: sem a chave, o mesmo worker falha fechado com WorkerSetupError (env) antes do modelo", async () => {
  const { root, log } = project(SHELL_WORKER());
  const out: Record<string, string> = {};
  const failure = await runWorker(
    "cw",
    { task: "x" },
    deps(root, log, new RecordingOps(root), out),
  ).catch((e: unknown) => e);
  expect(failure).toBeInstanceOf(WorkerSetupError);
  expect((failure as WorkerSetupError).failureClass).toBe("env");
  expect((failure as WorkerSetupError).message).toContain("unsandboxed_shell = true");
  expect(out.names).toBeUndefined();
});

test("R6: unsandboxed_shell = false e chave ausente são o mesmo padrão fechado", async () => {
  const { root, log } = project(SHELL_WORKER(), { root: "[workers]\nunsandboxed_shell = false\n" });
  const failure = await runWorker(
    "cw",
    { task: "x" },
    deps(root, log, new RecordingOps(root), {}),
  ).catch((e: unknown) => e);
  expect(failure).toBeInstanceOf(WorkerSetupError);
});

test("R6: sem a chave, jail = false continua recusado a worker com run_command", async () => {
  const { root } = project(SHELL_WORKER("jail = false"));
  await expect(loadWorkerPolicies(root)).rejects.toThrow(/unsandboxed_shell = true/);
  const { root: comChave } = project(SHELL_WORKER("jail = false"), { root: ON });
  expect((await loadWorkerPolicies(comChave)).cw).toMatchObject({ jail: false, unsandboxed: true });
});

test("R6: jail = true explícito vence o opt-in do projeto (segue exigindo o ai-jail)", async () => {
  const { root, log } = project(SHELL_WORKER("jail = true"), { root: ON });
  expect((await loadWorkerPolicies(root)).cw?.unsandboxed).toBeUndefined();
  const failure = await runWorker(
    "cw",
    { task: "x" },
    deps(root, log, new RecordingOps(root), {}),
  ).catch((e: unknown) => e);
  expect(failure).toBeInstanceOf(WorkerSetupError);
});

test("R6: a chave vem da config do projeto (.hx/config.toml; config.toml da raiz vence) e falha fechada se não for booleana", () => {
  expect(unsandboxedShellEnabled(project("").root)).toBe(false);
  expect(unsandboxedShellEnabled(project("", { hx: ON }).root)).toBe(true);
  expect(
    unsandboxedShellEnabled(
      project("", { hx: ON, root: "[workers]\nunsandboxed_shell = false\n" }).root,
    ),
  ).toBe(false);
  expect(() =>
    unsandboxedShellEnabled(project("", { root: '[workers]\nunsandboxed_shell = "sim"\n' }).root),
  ).toThrow(/booleano/);
});

test("R6: prepareRunStart acrescenta unsandboxed_workers aos avisos do run e emite o evento", () => {
  const { root, runDir, log } = project("", { root: ON });
  const warnings = ["unsandboxed_run"];
  prepareRunStart(root, log, warnings);
  expect(warnings).toEqual(["unsandboxed_run", UNSANDBOXED_WORKERS]);
  expect(events(runDir).some((e) => e.kind === UNSANDBOXED_WORKERS)).toBe(true);

  const off = project("");
  const none: string[] = [];
  prepareRunStart(off.root, off.log, none);
  expect(none).toEqual([]);
});

const reply = (content: string): LLMReply => ({
  content,
  toolCalls: [],
  raw: null,
  usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 },
  provider: null,
});

test("R6: o report do run marca unsandboxed_workers, e o worker roda sem jail nem sandboxFor", async () => {
  const { root } = project(SHELL_WORKER(), {
    root: `${ON}[operations]\nbackend = "local"\n[models]\nmain = "fake/coder"\n`,
  });
  mkdirSync(join(root, ".ai", "agents"));
  writeFileSync(
    join(root, ".ai", "agents", "main.md"),
    "---\nname: main\ndescription: d\ntools: read_file\n---\nprompt\n",
  );
  // PATH com git, mas sem ai-jail: o run precisa do git (origem/snapshot), não do jail.
  const bin = mkdtempSync(join(tmpdir(), "hx-r6-bin-"));
  symlinkSync(Bun.which("git", { PATH: savedPath ?? "" }) as string, join(bin, "git"));
  process.env.PATH = bin;
  const orch = new Orchestrator(await loadConfig(root), {
    echo: false,
    workerDeps: { retryDelayMs: 0 },
  });
  orch.llm = {
    defaultModel: "fake/coder",
    async complete() {
      return reply("feito");
    },
  } as never;
  orch.rebuildRegistry();
  const wf: Workflow = {
    name: "w",
    describe: "d",
    input: { type: "object", properties: {}, additionalProperties: true },
    initial: "WORK",
    phases: {
      WORK: {
        async run(ctx) {
          const r = await ctx.worker("cw", "rode os testes");
          return { ok: r.ok };
        },
        next: () => "DONE",
      },
    },
  };
  orch.workflows.register(wf);
  await orch.runWorkflow("w", {});
  const report = JSON.parse(readFileSync(join(orch.runDir, "report.json"), "utf8"));
  expect(orch.warnings).toContain(UNSANDBOXED_WORKERS);
  expect(report.warnings).toContain(UNSANDBOXED_WORKERS);
  expect(report.workers.completed).toBe(1);
});
