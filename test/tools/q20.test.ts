// SPEC-0013 Q20: sinal e deadline em registry/shell/delegate/spawn_team.
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Spend, defaultBudget } from "../../src/kernel/budget.ts";
import { EventLog } from "../../src/kernel/events.ts";
import type { AgentResult } from "../../src/kernel/loop.ts";
import type { AgentProfile } from "../../src/subagents/profiles.ts";
import { Sandbox } from "../../src/tools/fs.ts";
import { ToolRegistry, isAborted } from "../../src/tools/registry.ts";
import { shellTools } from "../../src/tools/shell.ts";
import { budgetWithDeadline, subagentTools } from "../../src/tools/subagent.ts";
import { teamTools } from "../../src/tools/team.ts";
import { esperarProcesso, esperarSemProcesso, sleepUnico } from "../proc-util.ts";

// ADR-0027 / SPEC-0014 W6: process groups and pgrep are POSIX-only (the kill-the-group checks use them).
const hasShell = process.platform !== "win32" && !!(Bun.which("bash") ?? Bun.which("sh"));
const tmp = () => mkdtempSync(join(tmpdir(), "hx-q20-"));

test("Q20: call repassa o contexto (signal, deadline) à ferramenta", async () => {
  let seen: unknown;
  const reg = new ToolRegistry([
    {
      name: "t",
      description: "",
      parameters: { type: "object" },
      fn: (_a, ctx) => {
        seen = ctx;
        return "ok";
      },
    },
  ]);
  const ac = new AbortController();
  await reg.call("t", {}, { signal: ac.signal, deadline: 123 });
  expect(seen).toEqual({ signal: ac.signal, deadline: 123 });
});

test("Q20.1: sinal abortado antes da chamada não executa a ferramenta", async () => {
  let ran = false;
  const reg = new ToolRegistry([
    {
      name: "t",
      description: "",
      parameters: { type: "object" },
      fn: () => {
        ran = true;
        return "ok";
      },
    },
  ]);
  const ac = new AbortController();
  ac.abort();
  const out = await reg.call("t", {}, { signal: ac.signal });
  expect(ran).toBe(false);
  expect(isAborted(out)).toBe(true);
});

test.skipIf(!hasShell)(
  "Q20.1: cancelar durante run_command('sleep 60') mata o filho em ≤ 2 s",
  async () => {
    const sb = new Sandbox(tmp());
    const reg = new ToolRegistry(shellTools(sb, ["sleep"]));
    const ac = new AbortController();
    const dorme = sleepUnico(61); // argv único: sem colisão com outras execuções da suíte
    const chamada = reg.call("run_command", { command: dorme }, { signal: ac.signal });
    // cancela só com o filho de pé (sem depender de um setTimeout fixo sob carga)
    expect(await esperarProcesso(dorme)).toBe(true);
    const t0 = performance.now();
    ac.abort();
    const out = await chamada;
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(isAborted(out)).toBe(true);
    expect(await esperarSemProcesso(dorme)).toBe(true);
  },
  15_000,
);

function fakeSandbox(timeouts: number[]): Sandbox {
  const ops = {
    root: "/r",
    readText: () => "",
    writeText: () => {},
    exists: () => false,
    isDir: () => false,
    listEntries: (): [string, boolean][] => [],
    run: async (_c: string, t: number) => {
      timeouts.push(t);
      return { exitCode: 1, stdout: "", stderr: "", timedOut: false };
    },
  };
  return { root: "/r", ops } as unknown as Sandbox;
}

test("Q20.2: timeout efetivo do comando é min(timeoutS, deadline restante)", async () => {
  const timeouts: number[] = [];
  const [run] = shellTools(fakeSandbox(timeouts), ["echo"], { timeoutS: 180 });
  await run!.fn({ command: "echo a" }, { deadline: Date.now() + 5_000 });
  expect(timeouts.at(-1)).toBeLessThanOrEqual(5);
  expect(timeouts.at(-1)).toBeGreaterThan(0);
  await run!.fn({ command: "echo a" });
  expect(timeouts.at(-1)).toBe(180);
});

test("Q20.2: deadline vencido não executa e devolve ERRO de wall-clock", async () => {
  const timeouts: number[] = [];
  const [run] = shellTools(fakeSandbox(timeouts), ["echo"]);
  const out = await run!.fn({ command: "echo x" }, { deadline: Date.now() - 1 });
  expect(out).toMatch(/^ERROR: .*max_wall_seconds/);
  expect(timeouts.length).toBe(0);
});

const prof = (name: string): AgentProfile => ({
  name,
  description: `perfil ${name}`,
  model: null,
  tools: [],
  systemPrompt: "s",
  maxIterations: 3,
  runtime: "model",
  eagerSkills: [],
});
const okRun: AgentResult = { ok: true, output: "feito", iterations: 1, reason: "completed" };

test("Q20.3: budgetWithDeadline limita maxWallSeconds ao restante", () => {
  const spend = new Spend();
  const b = { ...defaultBudget(), maxWallSeconds: 0 };
  const r = budgetWithDeadline(b, spend, Date.now() + 10_000);
  expect(r.maxWallSeconds).toBeGreaterThan(0);
  expect(r.maxWallSeconds).toBeLessThanOrEqual(10);
  const big = budgetWithDeadline({ ...b, maxWallSeconds: 3 }, spend, Date.now() + 10_000);
  expect(big.maxWallSeconds).toBe(3);
  expect(budgetWithDeadline(b, spend, undefined)).toBe(b);
});

test("Q20.3: delegate repassa o deadline restante ao filho", async () => {
  const seen: (number | undefined)[] = [];
  const [delegate] = subagentTools({
    llm: { defaultModel: "m", complete: async () => ({}) as never },
    log: new EventLog(tmp(), { echo: false }),
    spend: new Spend(),
    budget: defaultBudget(),
    depth: 0,
    profiles: { main: prof("main"), r: prof("r") },
    toolRegistry: new ToolRegistry(),
    skillsTools: [],
    runnerFactory: (_p, _d, _f, deadline) => {
      seen.push(deadline);
      return { run: async () => okRun };
    },
  });
  const deadline = Date.now() + 30_000;
  await delegate!.fn({ agent: "r", task: "x" }, { deadline });
  expect(seen).toEqual([deadline]);
});

test("Q20.3: delegate sem runnerFactory dá ao filho um teto de wall-clock ≤ restante", async () => {
  const log = new EventLog(tmp(), { echo: false });
  const [delegate] = subagentTools({
    llm: {
      defaultModel: "m",
      complete: async () => ({
        content: "pronto",
        toolCalls: [],
        raw: null,
        usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 },
        provider: null,
      }),
    },
    log,
    spend: new Spend(),
    budget: { ...defaultBudget(), maxWallSeconds: 0 },
    depth: 0,
    profiles: { main: prof("main"), r: prof("r") },
    toolRegistry: new ToolRegistry(),
    skillsTools: [],
  });
  const events: Record<string, unknown>[] = [];
  log.subscribe((rec) => {
    if (rec.kind === "delegate") events.push(rec);
  });
  await delegate!.fn({ agent: "r", task: "x" }, { deadline: Date.now() + 20_000 });
  const wall = Number(events[0]?.childWallSeconds);
  expect(wall).toBeGreaterThan(0);
  expect(wall).toBeLessThanOrEqual(20);
});

test("Q20.3: spawn_team repassa o deadline restante a cada filho", async () => {
  const seen: (number | undefined)[] = [];
  const [spawn] = teamTools({
    log: new EventLog(tmp(), { echo: false }),
    budget: defaultBudget(),
    depth: 0,
    profiles: { manager: prof("manager"), a: prof("a"), b: prof("b") },
    toolRegistry: new ToolRegistry(),
    skillsTools: [],
    runnerFactory: (_p, _d, _f, _span, deadline) => {
      seen.push(deadline);
      return { run: async () => okRun };
    },
    withEagerSkills: (p) => p,
  });
  const deadline = Date.now() + 30_000;
  await spawn!.fn(
    {
      assignments: JSON.stringify([
        { agent: "a", task: "1" },
        { agent: "b", task: "2" },
      ]),
    },
    { deadline },
  );
  expect(seen).toEqual([deadline, deadline]);
});
