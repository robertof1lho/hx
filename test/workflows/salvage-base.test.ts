// Auditoria de desfechos D4 (run `085c7a`): o agente commitou (um merge) dentro do IMPLEMENT e
// parou em `agent_max_iterations`; o resgate comparava contra o HEAD do fim, o diff saía vazio e
// o trabalho se perdia. Agora a base é o HEAD do início da fase: o que foi commitado conta.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import { HookRegistry } from "../../src/hooks/registry.ts";
import { Spend } from "../../src/kernel/budget.ts";
import { EventLog } from "../../src/kernel/events.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import { implementWorkflow } from "../../src/workflows/implement.ts";
import { createRunState, runWorkflow } from "../../src/workflows/runner.ts";
import type { Ctx } from "../../src/workflows/types.ts";

const hasGit = !!Bun.which("git");
const PROFILES = { profiles: { main: {} as never } };

function git(cwd: string, ...args: string[]): void {
  const r = Bun.spawnSync(["git", ...args], { cwd, stdout: "ignore", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
}

/** Repo git real com um commit; o run mora em `.hx/runs/r1` (fora do diff). */
async function repoCtx(agent: Ctx["agent"], gates: boolean[]) {
  const root = mkdtempSync(join(tmpdir(), "hx-salvage-"));
  git(root, "init", "-q");
  git(root, "config", "user.email", "t@t");
  git(root, "config", "user.name", "t");
  writeFileSync(join(root, "a.txt"), "a\n");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "root");
  const runDir = join(root, ".hx", "runs", "r1");
  mkdirSync(runDir, { recursive: true });
  const cfg = await loadConfig(root);
  const state = createRunState("r1", implementWorkflow.initial);
  state.data.reviewEnabled = false;
  const seen: boolean[] = [];
  const ctx: Ctx = {
    cfg,
    input: { task: "x" },
    log: new EventLog(runDir, { echo: false }),
    spend: new Spend(),
    budget: cfg.budget,
    hooks: new HookRegistry(),
    registry: new ToolRegistry(),
    runDir,
    state,
    agent,
    worker: async () => ({ ok: true, output: "", iterations: 0, reason: "completed" }),
    gates: async () => {
      const passed = gates[seen.length] ?? true;
      seen.push(passed);
      return {
        passed,
        summary: () => (passed ? "ok" : "falhou"),
        feedback: () => "",
        results: [],
      } as never;
    },
    sh: async (cmd) => {
      const p = Bun.spawnSync(["sh", "-c", cmd], { cwd: root, stdout: "pipe", stderr: "pipe" });
      return { exitCode: p.exitCode, stdout: p.stdout.toString(), stderr: p.stderr.toString() };
    },
  };
  return { root, ctx, seen };
}

/** O agente escreve `file`, commita e para no limite de iterações. */
function commitsAndHalts(root: () => string, file: string) {
  return async () => {
    writeFileSync(join(root(), file), "trabalho\n");
    git(root(), "add", file);
    git(root(), "commit", "-qm", `feat: ${file}`);
    return { ok: false, output: "", iterations: 30, reason: "max_iterations" };
  };
}

const events = (runDir: string) =>
  readFileSync(join(runDir, "events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as Record<string, unknown>);

test.skipIf(!hasGit)(
  "D4: trabalho commitado no IMPLEMENT que para no limite é resgatado (diff contra a base da fase)",
  async () => {
    let root = "";
    const env = await repoCtx(
      commitsAndHalts(() => root, "b.txt"),
      [true],
    );
    root = env.root;
    const s = await runWorkflow(implementWorkflow, env.ctx, PROFILES);
    expect(s.outcome).toBe("completed");
    expect(s.phases).toEqual(["IMPLEMENT", "VALIDATE"]);
    expect(env.seen).toEqual([true]);
    expect(events(env.ctx.runDir).find((e) => e.kind === "implement_limit_salvaged")).toMatchObject(
      { reason: "max_iterations", phase: "IMPLEMENT" },
    );
  },
);

test.skipIf(!hasGit)(
  "D4: IMPLEMENT no limite sem nada novo (nem commit) segue halted_no_progress",
  async () => {
    const env = await repoCtx(
      async () => ({ ok: false, output: "", iterations: 30, reason: "max_iterations" }),
      [],
    );
    const s = await runWorkflow(implementWorkflow, env.ctx, PROFILES);
    expect(s.outcome).toBe("halted_no_progress");
    expect(env.seen).toHaveLength(0);
  },
);

test.skipIf(!hasGit)(
  "D4: trabalho commitado no CORRECT que para no limite volta aos portões",
  async () => {
    let root = "";
    let n = 0;
    const env = await repoCtx(async () => {
      n += 1;
      if (n === 1) {
        // IMPLEMENT: muda sem commitar e conclui; o portão reprova.
        writeFileSync(join(root, "b.txt"), "primeira\n");
        return { ok: true, output: "", iterations: 3, reason: "completed" };
      }
      // CORRECT: corrige, commita tudo e para no limite.
      writeFileSync(join(root, "b.txt"), "corrigida\n");
      git(root, "add", "-A", "--", ".", ":(exclude).hx");
      git(root, "commit", "-qm", "fix: b");
      return { ok: false, output: "", iterations: 30, reason: "max_iterations" };
    }, [false, true]);
    root = env.root;
    const s = await runWorkflow(implementWorkflow, env.ctx, PROFILES);
    expect(s.outcome).toBe("completed");
    expect(s.phases).toEqual(["IMPLEMENT", "VALIDATE", "CORRECT_CHECK", "CORRECT", "VALIDATE"]);
    expect(events(env.ctx.runDir).find((e) => e.kind === "implement_limit_salvaged")).toMatchObject(
      { phase: "CORRECT" },
    );
  },
);
