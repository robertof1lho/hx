// paridade: reference/tests/test_spawn_team.py

import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Spend, defaultBudget } from "../../src/kernel/budget.ts";
import { EventLog } from "../../src/kernel/events.ts";
import type { LLMReply, Message } from "../../src/kernel/llm.ts";
import { AgentLoop, type AgentResult } from "../../src/kernel/loop.ts";
import type { AgentProfile } from "../../src/subagents/profiles.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import { teamTools } from "../../src/tools/team.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "hx-team-"));
const prof = (name: string): AgentProfile => ({
  name,
  description: `perfil ${name}`,
  model: null,
  tools: [],
  systemPrompt: "s",
  maxIterations: 2,
  runtime: "model",
  eagerSkills: [],
});
class FakeLLM {
  defaultModel = "m";
  constructor(private byAgent: Record<string, string>) {}
  async complete(m: Message[]): Promise<LLMReply> {
    // devolve o texto do perfil pedido, inferido pelo system prompt? Simplif.: 1º texto fixo
    const sys = String(m[0]?.content ?? "");
    const key = Object.keys(this.byAgent).find((k) => sys.includes(k)) ?? "";
    return {
      content: this.byAgent[key] ?? "ok",
      toolCalls: [],
      raw: null,
      usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 },
      provider: null,
    };
  }
}

function deps(over: Partial<import("../../src/tools/team.ts").TeamDeps> = {}) {
  const log = new EventLog(tmp(), { echo: false });
  const spend = new Spend();
  const budget = defaultBudget();
  const llm = new FakeLLM({ a: "feito por a", b: "feito por b" });
  return {
    log,
    budget,
    depth: 0,
    profiles: { manager: prof("manager"), a: prof("a"), b: prof("b") },
    toolRegistry: new ToolRegistry(),
    skillsTools: [],
    runnerFactory: (p: AgentProfile, d: number) =>
      new AgentLoop(llm as never, log, spend, budget, { depth: d }),
    withEagerSkills: (p: AgentProfile) => ({ ...p, systemPrompt: p.name }),
    ...over,
  };
}

test("spawn_team roda as tarefas e junta os relatórios", async () => {
  const [spawn] = teamTools(deps());
  const out = await spawn!.fn({
    assignments: JSON.stringify([
      { agent: "a", task: "tarefa A" },
      { agent: "b", task: "tarefa B" },
    ]),
  });
  expect(out).toContain("## a ✓");
  expect(out).toContain("feito por a");
  expect(out).toContain("## b ✓");
  expect(out).toContain("feito por b");
});

test("spawn_team: assignments inválido → ERRO; profundidade máxima → BLOQUEADO", async () => {
  const [spawn] = teamTools(deps());
  expect(await spawn!.fn({ assignments: "{}" })).toMatch(/ERRO/);
  const [spawnDeep] = teamTools(deps({ depth: 9, budget: defaultBudget({ maxSubagentDepth: 2 }) }));
  expect(await spawnDeep!.fn({ assignments: JSON.stringify([{ agent: "a", task: "x" }]) })).toMatch(
    /^BLOQUEADO/,
  );
});

// paridade: test_spawn_team_roda_de_verdade_em_paralelo — prova que é Promise.all,
// não um for-await serial (que daria max === 1).
test("spawn_team roda de verdade em paralelo (sobreposição no tempo)", async () => {
  let inFlight = 0;
  let max = 0;
  const runnerFactory = (_p: AgentProfile, _d: number) => ({
    async run(_prof: AgentProfile, _t: ToolRegistry, task: string): Promise<AgentResult> {
      inFlight += 1;
      max = Math.max(max, inFlight);
      await Bun.sleep(20);
      inFlight -= 1;
      return { ok: true, output: `done ${task}`, iterations: 1, reason: "completed" };
    },
  });
  const [spawn] = teamTools(deps({ runnerFactory }));
  const out = await spawn!.fn({
    assignments: JSON.stringify([
      { agent: "a", task: "parte 1" },
      { agent: "b", task: "parte 2" },
    ]),
  });
  expect(max).toBeGreaterThanOrEqual(2);
  expect(out).toContain("done parte 1");
  expect(out).toContain("done parte 2");
});

// paridade: test_spawn_team_recusa_agente_inexistente_sem_derrubar_os_outros
test("spawn_team: um agente inválido não derruba os irmãos", async () => {
  const [spawn] = teamTools(deps());
  const out = await spawn!.fn({
    assignments: JSON.stringify([
      { agent: "a", task: "boa" },
      { agent: "ninguem", task: "ruim" },
    ]),
  });
  expect(out).toContain("ERRO: agente 'ninguem' não existe");
  expect(out).toContain("## a ✓");
  expect(out).toContain("feito por a");
});

// risco #4 da spec: results.sort(...) por agente antes de juntar.
test("spawn_team: ordena os relatórios por agente", async () => {
  const [spawn] = teamTools(deps());
  const out = await spawn!.fn({
    assignments: JSON.stringify([
      { agent: "b", task: "tB" },
      { agent: "a", task: "tA" },
    ]),
  });
  expect(out.indexOf("## a")).toBeLessThan(out.indexOf("## b"));
});

// paridade: test_spawn_team_json_invalido_retorna_erro_legivel
test("spawn_team: JSON inválido cai no ramo de erro de parse", async () => {
  const [spawn] = teamTools(deps());
  expect(await spawn!.fn({ assignments: "não é json" })).toMatch(
    /^ERRO: 'assignments' precisa ser uma lista JSON/,
  );
});

// delegable exclui "manager" (o gerente não delega para si mesmo).
test("spawn_team: 'manager' não é delegável", async () => {
  const [spawn] = teamTools(deps());
  const out = await spawn!.fn({ assignments: JSON.stringify([{ agent: "manager", task: "x" }]) });
  expect(out).toContain("ERRO: agente 'manager' não existe");
});

const readEvents = async (log: EventLog) =>
  (await Bun.file(log.path).text())
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as Record<string, unknown>);

test("Q15.2: eventos de filho têm runId, parentSpanId, agentPath", async () => {
  const d = deps({ parentSpanId: "aaaabbbbccccdddd", agentPath: "manager" });
  const [spawn] = teamTools(d);
  await spawn!.fn({
    assignments: JSON.stringify([
      { agent: "a", task: "A" },
      { agent: "b", task: "B" },
    ]),
  });
  const evs = (await readEvents(d.log)).filter(
    (e) => e.kind === "child_start" || e.kind === "child_done",
  );
  expect(evs.length).toBe(4);
  for (const e of evs) {
    expect(e.runId).toBe(d.log.runId);
    expect(e.parentSpanId).toBe("aaaabbbbccccdddd");
    expect(String(e.agentPath)).toMatch(/^manager\/(a|b)#\d+$/);
    expect(String(e.spanId)).toMatch(/^[0-9a-f]{16}$/);
  }
});

test("Q15.3: spend dos filhos + pai = report.spend", async () => {
  const log = new EventLog(tmp(), { echo: false });
  const spend = new Spend();
  const budget = defaultBudget();
  const costly: Record<string, number> = { a: 0.01, b: 0.02 };
  const llm = {
    defaultModel: "m",
    async complete(m: Message[]): Promise<LLMReply> {
      const sys = String(m[0]?.content ?? "");
      return {
        content: "ok",
        toolCalls: [],
        raw: null,
        usage: { inputTokens: 1, outputTokens: 1, costUsd: costly[sys] ?? 0 },
        provider: null,
      };
    },
  };
  // gasto do pai fora do time
  spend.addLlm({ inputTokens: 1, outputTokens: 1, costUsd: 0.005 });
  const [spawn] = teamTools(
    deps({
      log,
      runnerFactory: (_p: AgentProfile, d: number) =>
        new AgentLoop(llm as never, log, spend, budget, { depth: d }),
    }),
  );
  await spawn!.fn({
    assignments: JSON.stringify([
      { agent: "a", task: "A" },
      { agent: "b", task: "B" },
    ]),
  });
  const evs = await readEvents(log);
  const children = evs
    .filter((e) => e.kind === "child_done")
    .reduce((s, e) => s + Number(e.spendUsd), 0);
  expect(children).toBeCloseTo(0.03, 9);
  expect(children + 0.005).toBeCloseTo(spend.usd, 9);
  const team = evs.find((e) => e.kind === "team_spend");
  expect(Number(team?.childrenUsd)).toBeCloseTo(0.03, 9);
});
