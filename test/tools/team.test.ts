// paridade: reference/tests/test_spawn_team.py

import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Spend, defaultBudget } from "../../src/kernel/budget.ts";
import { EventLog } from "../../src/kernel/events.ts";
import { LLMError, type LLMReply, type Message } from "../../src/kernel/llm.ts";
import { AgentLoop, type AgentResult } from "../../src/kernel/loop.ts";
import { git } from "../../src/operations/worktree.ts";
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
  expect(await spawn!.fn({ assignments: "{}" })).toMatch(/^ERROR:/);
  const [spawnDeep] = teamTools(deps({ depth: 9, budget: defaultBudget({ maxSubagentDepth: 2 }) }));
  expect(await spawnDeep!.fn({ assignments: JSON.stringify([{ agent: "a", task: "x" }]) })).toMatch(
    /^BLOCKED:/,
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
  expect(out).toContain("ERROR: agent 'ninguem' does not exist");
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
    /^ERROR: 'assignments' must be a JSON list/,
  );
});

// delegable exclui "manager" (o gerente não delega para si mesmo).
test("spawn_team: 'manager' não é delegável", async () => {
  const [spawn] = teamTools(deps());
  const out = await spawn!.fn({ assignments: JSON.stringify([{ agent: "manager", task: "x" }]) });
  expect(out).toContain("ERROR: agent 'manager' does not exist");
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

test("Q34.1 (team): filho com output_schema devolve JSON validado ou falha explícita", async () => {
  const schema = { type: "object", properties: { n: { type: "integer" } }, required: ["n"] };
  const mk = (summary: string): LLMReply => ({
    content: null,
    toolCalls: [{ id: "c", name: "complete_task", arguments: JSON.stringify({ summary }) }],
    raw: null,
    usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 },
    provider: null,
  });
  const script = [mk('{"n":1}'), mk('{"n":"x"}'), mk('{"n":"y"}')];
  const d = deps();
  const llm = { defaultModel: "m", complete: async () => script.shift()! };
  const spend = new Spend();
  const [spawn] = teamTools({
    ...d,
    profiles: {
      manager: prof("manager"),
      a: { ...prof("a"), maxIterations: 4, outputSchema: schema },
    },
    runnerFactory: (_p: AgentProfile, depth: number) =>
      new AgentLoop(llm as never, d.log, spend, d.budget, { depth }),
    withEagerSkills: (p: AgentProfile) => p,
  });
  const ok = await spawn!.fn({ assignments: JSON.stringify([{ agent: "a", task: "t" }]) });
  expect(ok).toContain("## a ✓");
  expect(ok).toContain('{"n":1}');
  const bad = await spawn!.fn({ assignments: JSON.stringify([{ agent: "a", task: "t" }]) });
  expect(bad).toContain("## a ✗");
  expect(bad).toContain("output_schema");
});

// ── Q30: isolamento por worktree ─────────────────────────────────────────────

async function tmpRepo(): Promise<string> {
  const d = tmp();
  await git(d, ["init", "-q"]);
  await git(d, ["config", "user.email", "t@t"]);
  await git(d, ["config", "user.name", "t"]);
  writeFileSync(join(d, "f.txt"), "linha\n");
  await git(d, ["add", "."]);
  await git(d, ["commit", "-qm", "init"]);
  return d;
}

class CwdRegistry extends ToolRegistry {
  constructor(readonly cwd: string) {
    super();
  }
}

/** Filho falso que escreve `content` em `file` dentro do cwd que recebeu. */
function writerDeps(repo: string, plan: Record<string, [string, string]>, seen: string[] = []) {
  return deps({
    runnerFactory: (p: AgentProfile) => ({
      run: async (_p: AgentProfile, tools: ToolRegistry): Promise<AgentResult> => {
        // Sem o worktree, `cwd` vazio escreveria (e commitaria) no repositório real do processo.
        if (!(tools instanceof CwdRegistry)) throw new Error("filho sem o registry do worktree");
        const cwd = tools.cwd;
        seen.push(cwd);
        const [file, content] = plan[p.name] ?? ["x", ""];
        writeFileSync(join(cwd, file), content);
        return { ok: true, output: `escrevi ${file}` } as AgentResult;
      },
    }),
    worktree: { repoRoot: repo, toolsFor: (cwd: string) => new CwdRegistry(cwd) },
  });
}

const wtCount = async (repo: string) =>
  (await git(repo, ["worktree", "list", "--porcelain"])).stdout
    .split("\n")
    .filter((l) => l.startsWith("worktree ")).length;

test("Q30.1 cada filho recebe worktree próprio e devolve patch", async () => {
  const repo = await tmpRepo();
  const seen: string[] = [];
  const [spawn] = teamTools(writerDeps(repo, { a: ["a.txt", "A\n"], b: ["b.txt", "B\n"] }, seen));
  const out = await spawn!.fn({
    isolation: "worktree",
    assignments: JSON.stringify([
      { agent: "a", task: "x" },
      { agent: "b", task: "y" },
    ]),
  });
  expect(seen).toHaveLength(2);
  expect(new Set(seen).size).toBe(2);
  for (const s of seen) expect(s).not.toBe(repo);
  expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("A\n");
  expect(readFileSync(join(repo, "b.txt"), "utf8")).toBe("B\n");
  expect(out).toContain("patch a#0: applied");
});

test("Q30.2 dois filhos no mesmo arquivo: conflito reportado sem corromper o principal", async () => {
  const repo = await tmpRepo();
  const [spawn] = teamTools(writerDeps(repo, { a: ["f.txt", "de a\n"], b: ["f.txt", "de b\n"] }));
  const out = await spawn!.fn({
    isolation: "worktree",
    assignments: JSON.stringify([
      { agent: "a", task: "x" },
      { agent: "b", task: "y" },
    ]),
  });
  expect(out).toContain("CONFLICT");
  const f = readFileSync(join(repo, "f.txt"), "utf8");
  expect(f).toBe("de a\n");
  expect(f).not.toContain("<<<<<<<");
});

test("S2: o 1º CONFLICT: do run leva o procedimento de conflitos-de-merge; os seguintes só o citam", async () => {
  const repo = await tmpRepo();
  const plan: Record<string, [string, string]> = { a: ["f.txt", "de a\n"], b: ["f.txt", "de b\n"] };
  const [spawn] = teamTools({ ...writerDeps(repo, plan), conflictProcedure: "CORPO-PROCEDIMENTO" });
  const call = () =>
    spawn!.fn({
      isolation: "worktree",
      assignments: JSON.stringify([
        { agent: "a", task: "x" },
        { agent: "b", task: "y" },
      ]),
    });
  const first = await call();
  expect(first).toContain("CONFLICT:");
  expect(first).toContain('<skill name="conflitos-de-merge">\nCORPO-PROCEDIMENTO\n</skill>');
  expect(first.split("CORPO-PROCEDIMENTO")).toHaveLength(2);
  // o principal agora tem "de a"; b e a escrevem outra coisa: conflito de novo
  plan.a = ["f.txt", "de a 2\n"];
  plan.b = ["f.txt", "de b 2\n"];
  const second = await call();
  expect(second).toContain("CONFLICT:");
  expect(second).not.toContain("CORPO-PROCEDIMENTO");
  expect(second).toContain("procedure given with the first CONFLICT: result above");
});

test("S2: sem a skill no projeto, ou sem conflito, nada é anexado", async () => {
  const repo = await tmpRepo();
  const [bare] = teamTools(writerDeps(repo, { a: ["f.txt", "de a\n"], b: ["f.txt", "de b\n"] }));
  const out = await bare!.fn({
    isolation: "worktree",
    assignments: JSON.stringify([
      { agent: "a", task: "x" },
      { agent: "b", task: "y" },
    ]),
  });
  expect(out).toContain("CONFLICT:");
  expect(out).not.toContain("## conflict procedure");
  const repo2 = await tmpRepo();
  const [clean] = teamTools({
    ...writerDeps(repo2, { a: ["a.txt", "A\n"], b: ["b.txt", "B\n"] }),
    conflictProcedure: "CORPO-PROCEDIMENTO",
  });
  const ok = await clean!.fn({
    isolation: "worktree",
    assignments: JSON.stringify([
      { agent: "a", task: "x" },
      { agent: "b", task: "y" },
    ]),
  });
  expect(ok).not.toContain("CORPO-PROCEDIMENTO");
});

test("Q30.3 git worktree list limpo após sucesso e abort", async () => {
  const repo = await tmpRepo();
  const [spawn] = teamTools(writerDeps(repo, { a: ["a.txt", "A\n"] }));
  await spawn!.fn({
    isolation: "worktree",
    assignments: JSON.stringify([{ agent: "a", task: "x" }]),
  });
  expect(await wtCount(repo)).toBe(1);

  const ac = new AbortController();
  const [spawnAbort] = teamTools(
    deps({
      runnerFactory: () => ({
        run: async (): Promise<AgentResult> => {
          ac.abort();
          throw new Error("abortado");
        },
      }),
      worktree: { repoRoot: repo, toolsFor: (cwd: string) => new CwdRegistry(cwd) },
    }),
  );
  await Promise.resolve(
    spawnAbort!.fn(
      { isolation: "worktree", assignments: JSON.stringify([{ agent: "a", task: "x" }]) },
      { signal: ac.signal },
    ),
  ).catch(() => "");
  expect(ac.signal.aborted).toBe(true);
  expect(await wtCount(repo)).toBe(1);
});

test("Q30.4 isolation:'worktree' sem suporte falha fechado (nenhum filho roda)", async () => {
  let ran = 0;
  const [spawn] = teamTools(
    deps({
      runnerFactory: () => ({
        run: async (): Promise<AgentResult> => {
          ran++;
          return { ok: true, output: "rodei no root compartilhado" } as AgentResult;
        },
      }),
    }),
  );
  const out = await spawn!.fn({
    isolation: "worktree",
    assignments: JSON.stringify([{ agent: "a", task: "x" }]),
  });
  expect(out).toStartWith("ERROR:");
  expect(out).toContain("isolation");
  expect(ran).toBe(0);
  // valor desconhecido também é recusado, nunca tratado como "none"
  const repo = await tmpRepo();
  const [spawnWt] = teamTools(writerDeps(repo, { a: ["a.txt", "A\n"] }));
  const bad = await spawnWt!.fn({
    isolation: "container",
    assignments: JSON.stringify([{ agent: "a", task: "x" }]),
  });
  expect(bad).toStartWith("ERROR:");
});

test("Q30.5 filho que commita no worktree não perde o trabalho", async () => {
  const repo = await tmpRepo();
  const [spawn] = teamTools(
    deps({
      runnerFactory: () => ({
        run: async (_p: AgentProfile, tools: ToolRegistry): Promise<AgentResult> => {
          if (!(tools instanceof CwdRegistry)) throw new Error("filho sem o registry do worktree");
          const cwd = tools.cwd;
          writeFileSync(join(cwd, "commitado.txt"), "C\n");
          writeFileSync(join(cwd, "f.txt"), "linha\nmais\n");
          await git(cwd, ["add", "-A"]);
          await git(cwd, ["-c", "user.email=c@c", "-c", "user.name=c", "commit", "-qm", "filho"]);
          writeFileSync(join(cwd, "solto.txt"), "S\n"); // não rastreado, depois do commit
          return { ok: true, output: "commitei" } as AgentResult;
        },
      }),
      worktree: { repoRoot: repo, toolsFor: (cwd: string) => new CwdRegistry(cwd) },
    }),
  );
  const out = await spawn!.fn({
    isolation: "worktree",
    assignments: JSON.stringify([{ agent: "a", task: "x" }]),
  });
  expect(out).toContain("patch a#0: applied");
  expect(readFileSync(join(repo, "commitado.txt"), "utf8")).toBe("C\n");
  expect(readFileSync(join(repo, "f.txt"), "utf8")).toBe("linha\nmais\n");
  expect(readFileSync(join(repo, "solto.txt"), "utf8")).toBe("S\n");
});

test("Q30.6 filho parte do working tree sujo do pai (modificado e não rastreado)", async () => {
  const repo = await tmpRepo();
  writeFileSync(join(repo, "f.txt"), "pai-sujo\n");
  writeFileSync(join(repo, "novo-do-pai.txt"), "N\n");
  const seen: Record<string, string> = {};
  const [spawn] = teamTools(
    deps({
      runnerFactory: () => ({
        run: async (_p: AgentProfile, tools: ToolRegistry): Promise<AgentResult> => {
          if (!(tools instanceof CwdRegistry)) throw new Error("filho sem o registry do worktree");
          const cwd = tools.cwd;
          seen.f = readFileSync(join(cwd, "f.txt"), "utf8");
          seen.novo = existsSync(join(cwd, "novo-do-pai.txt"))
            ? readFileSync(join(cwd, "novo-do-pai.txt"), "utf8")
            : "(ausente)";
          writeFileSync(join(cwd, "f.txt"), "pai-sujo\nfilho\n");
          return { ok: true, output: "ok" } as AgentResult;
        },
      }),
      worktree: { repoRoot: repo, toolsFor: (cwd: string) => new CwdRegistry(cwd) },
    }),
  );
  const out = await spawn!.fn({
    isolation: "worktree",
    assignments: JSON.stringify([{ agent: "a", task: "x" }]),
  });
  expect(seen).toEqual({ f: "pai-sujo\n", novo: "N\n" });
  expect(out).toContain("patch a#0: applied");
  expect(readFileSync(join(repo, "f.txt"), "utf8")).toBe("pai-sujo\nfilho\n");
  // o índice e o HEAD do pai ficam intactos: nada foi commitado nem adicionado
  expect((await git(repo, ["status", "--porcelain"])).stdout).toBe(
    " M f.txt\n?? novo-do-pai.txt\n",
  );
  expect((await git(repo, ["rev-list", "--count", "HEAD"])).stdout.trim()).toBe("1");
});

// SPEC-0013 Q54.6: filho que lança (ex.: LLMError 429 do proxy) não derruba o time sem rastro.
test("Q54.6: filho que lança vira child_done ok=false; o irmão segue e o time responde", async () => {
  const d = deps();
  const seen: Record<string, unknown>[] = [];
  d.log.subscribe((e) => seen.push(e));
  const ok = new FakeLLM({ a: "feito por a" });
  const boom = {
    defaultModel: "m",
    complete: async (): Promise<LLMReply> => {
      throw new LLMError("HTTP 429 do proxy: usage_limit_reached", 429, true);
    },
  };
  const [spawn] = teamTools({
    ...d,
    runnerFactory: (p: AgentProfile, depth: number) =>
      new AgentLoop((p.name === "b" ? boom : ok) as never, d.log, new Spend(), d.budget, {
        depth,
      }),
  });
  const out = await spawn!.fn({
    assignments: JSON.stringify([
      { agent: "a", task: "tarefa A" },
      { agent: "b", task: "tarefa B" },
    ]),
  });
  expect(out).toContain("feito por a");
  expect(out).toContain("429");
  const done = seen.filter((e) => e.kind === "child_done");
  expect(done.find((e) => e.agent === "b")).toMatchObject({ ok: false, reason: "llm_error" });
  expect(done.find((e) => e.agent === "a")).toMatchObject({ ok: true });
});

// SPEC-0013 A40: a fatia de cada trabalhador é 30%/n com n = atribuições do time, não o número de
// perfis delegáveis (com 16 perfis, 2 trabalhadores recebiam ~2% cada).
test("BUDGET: fração por trabalhador = 0.3 / número de atribuições", async () => {
  const fractions: number[] = [];
  const many = Object.fromEntries(
    ["manager", "a", "b", "c", "d", "e", "f"].map((n) => [n, prof(n)]),
  );
  const runnerFactory = (_p: AgentProfile, _d: number, fraction: number) => {
    fractions.push(fraction);
    return {
      async run(): Promise<AgentResult> {
        return { ok: true, output: "ok", iterations: 1, reason: "completed" };
      },
    };
  };
  const [spawn] = teamTools(deps({ profiles: many, runnerFactory }));
  await spawn!.fn({
    assignments: JSON.stringify([
      { agent: "a", task: "1" },
      { agent: "b", task: "2" },
    ]),
  });
  expect(fractions).toEqual([0.15, 0.15]);
  fractions.length = 0;
  await spawn!.fn({ assignments: JSON.stringify([{ agent: "a", task: "só" }]) });
  expect(fractions).toEqual([0.3]);
});

test("STATUS: BLOCKED/NEEDS_CONTEXT viram ✗ com o status exposto; sem linha de status, como hoje", async () => {
  const d = deps();
  const seen: Record<string, unknown>[] = [];
  d.log.subscribe((e) => seen.push(e));
  const reports: Record<string, string> = {
    a: "BLOCKED\n## Notes\nfile outside Change",
    b: "DONE_WITH_CONCERNS\n## Notes\nassumed UTC",
    c: "NEEDS_CONTEXT\nwhich table?",
    e: "relatório livre",
  };
  const runnerFactory = (p: AgentProfile) => ({
    async run(): Promise<AgentResult> {
      return { ok: true, output: reports[p.name] ?? "", iterations: 1, reason: "completed" };
    },
  });
  const profiles = Object.fromEntries(["manager", "a", "b", "c", "e"].map((n) => [n, prof(n)]));
  const [spawn] = teamTools(deps({ log: d.log, profiles, runnerFactory }));
  const out = await spawn!.fn({
    assignments: JSON.stringify(["a", "b", "c", "e"].map((agent) => ({ agent, task: "t" }))),
  });
  expect(out).toContain("## a ✗ status=BLOCKED");
  expect(out).toContain("## b ✓ status=DONE_WITH_CONCERNS");
  expect(out).toContain("## c ✗ status=NEEDS_CONTEXT");
  expect(out).toContain("## e ✓\n");
  const done = seen.filter((e) => e.kind === "child_done");
  expect(done.find((e) => e.agent === "a")).toMatchObject({
    ok: false,
    status: "BLOCKED",
    reason: "status_blocked",
  });
  expect(done.find((e) => e.agent === "c")).toMatchObject({
    ok: false,
    reason: "status_needs_context",
  });
  expect(done.find((e) => e.agent === "b")).toMatchObject({
    ok: true,
    status: "DONE_WITH_CONCERNS",
  });
  expect(done.find((e) => e.agent === "e")).not.toHaveProperty("status");
});

// Tarefa J: o time com `edit_file` falso e a permissão que veta `docs/adr/**`.
const vetoReply = (content: string, path?: string): LLMReply => ({
  content,
  toolCalls: path ? [{ id: "c0", name: "edit_file", arguments: JSON.stringify({ path }) }] : [],
  raw: null,
  usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 },
  provider: null,
});
async function vetoTeam(
  scripts: Record<string, LLMReply[]>,
  assignments: { agent: string; task: string }[],
) {
  const d = deps();
  const seen: Record<string, unknown>[] = [];
  d.log.subscribe((e) => seen.push(e));
  // roteiro por perfil (o system prompt é o nome do perfil, por `withEagerSkills`)
  const llm = {
    defaultModel: "m",
    async complete(m: Message[]): Promise<LLMReply> {
      return scripts[String(m[0]?.content ?? "")]?.shift() ?? vetoReply("fim");
    },
  };
  const edit = {
    name: "edit_file",
    description: "e",
    parameters: { type: "object", properties: { path: { type: "string" } } },
    mutates: true,
    writesFiles: true,
    fn: (a: Record<string, unknown>) => `ok: ${String(a.path)}`,
  };
  const permissions = {
    check: (_t: string, a: Record<string, unknown>) =>
      String(a.path ?? "").startsWith("docs/adr/")
        ? ({ allow: false, result: "BLOCKED: protected path" } as const)
        : ({ allow: true } as const),
  };
  const withTools = (name: string): AgentProfile => ({ ...prof(name), tools: ["edit_file"] });
  const spend = new Spend();
  const [spawn] = teamTools(
    deps({
      log: d.log,
      profiles: {
        manager: prof("manager"),
        curator: withTools("curator"),
        writer: withTools("writer"),
      },
      toolRegistry: new ToolRegistry([edit]),
      runnerFactory: (_p: AgentProfile, depth: number) =>
        new AgentLoop(llm, d.log, spend, d.budget, { depth, permissions }),
    }),
  );
  const out = await spawn!.fn({ assignments: JSON.stringify(assignments) });
  return { out, done: seen.filter((e) => e.kind === "child_done") };
}

test("J1: spawn_team agrega o status por membro — vetado sem mudança vira ✗ status=BLOCKED", async () => {
  const { out, done } = await vetoTeam(
    {
      curator: [vetoReply("", "docs/adr/0008-x.md"), vetoReply("Não consegui alterar o ADR-0008.")],
      writer: [vetoReply("", "docs/guide.md"), vetoReply("feito")],
    },
    [
      { agent: "curator", task: "Amend docs/adr/0008-x.md." },
      { agent: "writer", task: "Fix docs/guide.md." },
    ],
  );
  expect(out).toContain("## curator ✗ status=BLOCKED blocked=docs/adr/0008-x.md\n");
  expect(out).toContain("## writer ✓\n");
  expect(done.find((e) => e.agent === "curator")).toMatchObject({
    ok: false,
    status: "BLOCKED",
    reason: "tool_calls_blocked",
    blocked: ["docs/adr/0008-x.md"],
  });
  const ok = done.find((e) => e.agent === "writer");
  expect(ok).toMatchObject({ ok: true });
  expect(ok).not.toHaveProperty("status");
  expect(ok).not.toHaveProperty("blocked");
});

test("J1: membros do mesmo perfil não herdam os vetos um do outro — status só do relatório", async () => {
  const { out, done } = await vetoTeam(
    {
      curator: [
        vetoReply("", "docs/adr/0008-x.md"),
        vetoReply("", "docs/adr/0008-x.md"),
        vetoReply("fim"),
        vetoReply("fim"),
      ],
    },
    [
      { agent: "curator", task: "Amend docs/adr/0008-x.md." },
      { agent: "curator", task: "Amend docs/adr/0008-x.md too." },
    ],
  );
  expect(out).not.toContain("status=");
  expect(done.map((e) => e.ok)).toEqual([true, true]);
});
