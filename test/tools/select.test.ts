// ADR-0034 (R2): best-of-N no `spawn_team` (`select: "best"`). N candidatos na mesma tarefa, cada
// um no seu worktree; portões em código descartam quem falha; o `selection-judge` é chamado duas
// vezes com a ordem trocada e só um vencedor consistente é aplicado. Discordância ou `NONE` não
// aplicam nada.
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultBudget } from "../../src/kernel/budget.ts";
import { EventLog } from "../../src/kernel/events.ts";
import type { AgentResult } from "../../src/kernel/loop.ts";
import { git } from "../../src/operations/worktree.ts";
import type { AgentProfile } from "../../src/subagents/profiles.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import {
  decideSelection,
  parseSelection,
  seededRandom,
  selectionRequest,
  shuffle,
} from "../../src/tools/select.ts";
import { type TeamDeps, teamTools } from "../../src/tools/team.ts";

const hasGit = !!Bun.which("git");
const tmp = () => mkdtempSync(join(tmpdir(), "hx-select-"));

const SCHEMA = {
  type: "object",
  required: ["winner"],
  properties: { winner: { type: "string" }, ranking: { type: "array" } },
};
const prof = (name: string, extra: Partial<AgentProfile> = {}): AgentProfile => ({
  name,
  description: `perfil ${name}`,
  model: null,
  tools: [],
  systemPrompt: "s",
  maxIterations: 2,
  runtime: "model",
  eagerSkills: [],
  ...extra,
});

class CwdRegistry extends ToolRegistry {
  constructor(readonly cwd: string) {
    super();
  }
}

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

/** Como o juiz falso escolhe: recebe a ordem dos ids e o conteúdo de x.txt por id. */
type Strategy = (order: string[], content: Record<string, string>) => string;

interface Harness {
  deps: TeamDeps;
  events: Record<string, unknown>[];
  judgeMessages: string[];
}

function harness(repo: string, writes: Record<string, string>, strategy: Strategy): Harness {
  const events: Record<string, unknown>[] = [];
  const judgeMessages: string[] = [];
  const log = new EventLog(tmp(), { echo: false, subscribers: [(r) => events.push(r)] });
  const deps: TeamDeps = {
    log,
    budget: defaultBudget(),
    depth: 0,
    profiles: {
      manager: prof("manager"),
      "alpha-impl": prof("alpha-impl"),
      "beta-impl": prof("beta-impl"),
      "gamma-impl": prof("gamma-impl"),
      "selection-judge": prof("selection-judge", { outputSchema: SCHEMA }),
    },
    toolRegistry: new ToolRegistry(),
    skillsTools: [],
    withEagerSkills: (p) => p,
    runnerFactory: (p) => ({
      run: async (_p: AgentProfile, tools: ToolRegistry, task: string): Promise<AgentResult> => {
        if (!(tools instanceof CwdRegistry)) throw new Error("filho sem registry do worktree");
        if (p.name === "selection-judge") {
          judgeMessages.push(task);
          const order = [...task.matchAll(/^- (C\d+):/gm)].map((m) => m[1] ?? "");
          const content: Record<string, string> = {};
          for (const id of order) content[id] = readFileSync(join(tools.cwd, id, "x.txt"), "utf8");
          // o juiz escreve uma sonda no Scratch: ela some com o diretório de juízo
          writeFileSync(join(tools.cwd, order[0] ?? "", "probe.txt"), "sonda");
          return {
            ok: true,
            output: JSON.stringify({ winner: strategy(order, content), ranking: order }),
            iterations: 1,
            reason: "",
          } as AgentResult;
        }
        writeFileSync(join(tools.cwd, "x.txt"), writes[p.name] ?? "");
        return {
          ok: true,
          output: `relatório de ${p.name}`,
          iterations: 1,
          reason: "",
        } as AgentResult;
      },
    }),
    worktree: { repoRoot: repo, toolsFor: (cwd: string) => new CwdRegistry(cwd) },
    select: {
      runGates: async (cwd: string) => {
        const bad = readFileSync(join(cwd, "x.txt"), "utf8") === "BAD";
        return { passed: !bad, summary: bad ? "t: FAIL" : "t: ok" };
      },
      random: seededRandom(42),
    },
  };
  return { deps, events, judgeMessages };
}

const best = (agents: string[], task = "implemente x") => ({
  select: "best",
  assignments: JSON.stringify(agents.map((agent) => ({ agent, task }))),
});

const wtCount = async (repo: string) =>
  (await git(repo, ["worktree", "list", "--porcelain"])).stdout
    .split("\n")
    .filter((l) => l.startsWith("worktree ")).length;

const byContent =
  (want: string): Strategy =>
  (order, content) =>
    order.find((id) => content[id] === want) ?? "NONE";

test.skipIf(!hasGit)(
  "C3: vencedor consistente nas duas ordens → só o patch dele é aplicado",
  async () => {
    const repo = await tmpRepo();
    const h = harness(repo, { "alpha-impl": "A", "beta-impl": "B" }, byContent("B"));
    const [spawn] = teamTools(h.deps);
    const out = await spawn!.fn(best(["alpha-impl", "beta-impl"]));
    expect(out).toContain("## best-of-N: applied candidate");
    expect(out).toContain("relatório de beta-impl");
    expect(readFileSync(join(repo, "x.txt"), "utf8")).toBe("B");
    // duas chamadas, ordem trocada, sem autor no texto do juiz
    expect(h.judgeMessages).toHaveLength(2);
    const orders = h.judgeMessages.map((m) => [...m.matchAll(/^- (C\d+):/gm)].map((x) => x[1]));
    expect(orders[1]).toEqual([...(orders[0] ?? [])].reverse());
    for (const m of h.judgeMessages) {
      expect(m).not.toContain("alpha-impl");
      expect(m).not.toContain("beta-impl");
      expect(m).not.toContain("relatório de");
      expect(m).toContain("implemente x");
      expect(m).toContain("Scratch: hx-probes/");
    }
    const sel = h.events.find((e) => e.kind === "selection");
    expect(sel).toMatchObject({ applied: true, reason: "applied" });
    // sondas e candidatos não sobram; a sonda não foi aplicada
    expect(existsSync(join(repo, "probe.txt"))).toBe(false);
    expect(await wtCount(repo)).toBe(1);
    // candidatos não entram no livro do desfecho como delegações comuns
    const done = h.events.filter((e) => e.kind === "child_done");
    expect(done.every((e) => e.candidate === true)).toBe(true);
  },
);

test.skipIf(!hasGit)(
  "C3: juiz que muda de ideia com a ordem → nada é aplicado, falha com motivo",
  async () => {
    const repo = await tmpRepo();
    // escolhe sempre o primeiro listado: viés de posição puro
    const h = harness(repo, { "alpha-impl": "A", "beta-impl": "B" }, (order) => order[0] ?? "");
    const [spawn] = teamTools(h.deps);
    const out = await spawn!.fn(best(["alpha-impl", "beta-impl"]));
    expect(out).toMatch(/^ERROR: best-of-N applied nothing: inconsistent/);
    expect(out).toContain("Nothing was applied");
    expect(existsSync(join(repo, "x.txt"))).toBe(false);
    expect(h.events.find((e) => e.kind === "selection")).toMatchObject({ applied: false });
    expect(await wtCount(repo)).toBe(1);
  },
);

test.skipIf(!hasGit)("C3: winner NONE nas duas ordens → nada é aplicado", async () => {
  const repo = await tmpRepo();
  const h = harness(repo, { "alpha-impl": "A", "beta-impl": "B" }, () => "NONE");
  const [spawn] = teamTools(h.deps);
  const out = await spawn!.fn(best(["alpha-impl", "beta-impl"]));
  expect(out).toContain("winner NONE");
  expect(existsSync(join(repo, "x.txt"))).toBe(false);
});

test.skipIf(!hasGit)("C3: candidato que falha nos portões sai antes do juiz", async () => {
  const repo = await tmpRepo();
  const h = harness(
    repo,
    { "alpha-impl": "BAD", "beta-impl": "B", "gamma-impl": "G" },
    byContent("G"),
  );
  const [spawn] = teamTools(h.deps);
  const out = await spawn!.fn(best(["alpha-impl", "beta-impl", "gamma-impl"]));
  expect(out).toContain("alpha-impl#0: gates failed (t: FAIL)");
  for (const m of h.judgeMessages) expect([...m.matchAll(/^- (C\d+):/gm)]).toHaveLength(2);
  expect(readFileSync(join(repo, "x.txt"), "utf8")).toBe("G");
});

test.skipIf(!hasGit)(
  "C3: todos falham nos portões → o juiz nem roda e nada é aplicado",
  async () => {
    const repo = await tmpRepo();
    const h = harness(repo, { "alpha-impl": "BAD", "beta-impl": "BAD" }, byContent("BAD"));
    const [spawn] = teamTools(h.deps);
    const out = await spawn!.fn(best(["alpha-impl", "beta-impl"]));
    expect(out).toContain("no candidate passed the gates");
    expect(h.judgeMessages).toHaveLength(0);
    expect(existsSync(join(repo, "x.txt"))).toBe(false);
  },
);

test.skipIf(!hasGit)(
  "select best: tarefas diferentes, um só candidato ou sem worktree → erro, nenhum filho roda",
  async () => {
    const repo = await tmpRepo();
    const h = harness(repo, {}, () => "NONE");
    const [spawn] = teamTools(h.deps);
    const diff = await spawn!.fn({
      select: "best",
      assignments: JSON.stringify([
        { agent: "alpha-impl", task: "x" },
        { agent: "beta-impl", task: "y" },
      ]),
    });
    expect(diff).toMatch(/^ERROR: .*SAME assignment/);
    expect(await spawn!.fn(best(["alpha-impl"]))).toMatch(/^ERROR: .*at least 2/);
    const { worktree: _w, ...noWt } = h.deps;
    const [spawn2] = teamTools(noWt);
    expect(await spawn2!.fn(best(["alpha-impl", "beta-impl"]))).toMatch(/^ERROR: .*worktree/);
    expect(await spawn!.fn({ ...best(["alpha-impl", "beta-impl"]), select: "x" })).toMatch(
      /^ERROR: invalid select/,
    );
    expect(h.events.some((e) => e.kind === "child_start")).toBe(false);
  },
);

test("select: o parâmetro só aparece com worktree, portões e selection-judge", () => {
  const repo = tmp();
  const h = harness(repo, {}, () => "NONE");
  const [withSel] = teamTools(h.deps);
  expect(Object.keys((withSel!.parameters as { properties: object }).properties)).toContain(
    "select",
  );
  const { select: _s, ...noSel } = h.deps;
  const [without] = teamTools(noSel);
  expect(Object.keys((without!.parameters as { properties: object }).properties)).not.toContain(
    "select",
  );
});

test("decideSelection: consistente → vencedor; discordante, NONE ou id desconhecido → nada", () => {
  expect(decideSelection("C2", "C2", ["C1", "C2"])).toEqual({ ok: true, winner: "C2" });
  expect(decideSelection("C1", "C2", ["C1", "C2"]).ok).toBe(false);
  expect(decideSelection("NONE", "NONE", ["C1", "C2"]).ok).toBe(false);
  expect(decideSelection("C9", "C9", ["C1", "C2"]).ok).toBe(false);
});

test("shuffle com semente é determinístico e é uma permutação", () => {
  const a = shuffle([1, 2, 3, 4, 5], seededRandom(7));
  const b = shuffle([1, 2, 3, 4, 5], seededRandom(7));
  expect(a).toEqual(b);
  expect([...a].sort()).toEqual([1, 2, 3, 4, 5]);
});

test("selectionRequest e parseSelection", () => {
  const msg = selectionRequest("faça x", "abc123", [
    { id: "C1", dir: "C1", patchFile: "patches/C1.patch", gates: "t: ok" },
  ]);
  expect(msg).toContain("<task>\nfaça x\n</task>");
  expect(msg).toContain("Base: abc123");
  expect(msg).toContain("- C1: directory C1/, patch patches/C1.patch");
  expect(
    parseSelection('{"winner":"C1","ranking":["C1"],"confidence":"high","decided_by":"execution"}'),
  ).toEqual({
    winner: "C1",
    ranking: ["C1"],
    confidence: "high",
    decidedBy: "execution",
  });
  expect(parseSelection("not json")).toBeUndefined();
});
