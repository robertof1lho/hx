// SPEC-0013 Q11.1 e Q11.3: hx eval roda a suíte e grava JSONL; o veredito não chama LLM.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evalCommand } from "../../src/cli-commands/eval.ts";
import {
  hxAgent,
  parseHxSummary,
  reviewVerdictFromEvents,
  toolStatsFromEvents,
} from "../../src/eval/agent.ts";
import { runOracle } from "../../src/eval/oracle.ts";
import { loadSuite } from "../../src/eval/suite.ts";
import type { AgentRunner, Workspaces } from "../../src/eval/types.ts";

const EVALS = join(import.meta.dir, "..", "..", "evals");

const FIELDS = [
  "pass",
  "outcome",
  "failureClass",
  "usdEquivalent",
  "tokens",
  "tokensCached",
  "iterations",
  "wall_s",
  "tools",
];

let tmp: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "hx-eval-"));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

/** Workspace falso: diretório vazio por tentativa (o oráculo real falha nele). */
function fakeWorkspaces(): Workspaces & { prepared: number; disposed: number } {
  const ws = {
    prepared: 0,
    disposed: 0,
    async prepare() {
      ws.prepared += 1;
      return mkdtempSync(join(tmp, "ws-"));
    },
    async dispose(dir: string) {
      ws.disposed += 1;
      rmSync(dir, { recursive: true, force: true });
    },
  };
  return ws;
}

/** "LLM falso": só conta chamadas; quem decide pass/fail é o oráculo real. */
function fakeAgent(counter: { calls: number }): AgentRunner {
  return async (task) => {
    counter.calls += 1;
    expect(task).toContain("## Critérios");
    return {
      outcome: "completed",
      failureClass: null,
      usdEquivalent: 0.5,
      tokens: 1000,
      tokensCached: 200,
      inputTokens: 900,
      iterations: 4,
      tools: { edit_file: { calls: 2, erro: 1, bloqueado: 0 } },
      runId: "fake",
    };
  };
}

describe("hx eval", () => {
  it("Q11.1: `hx eval smoke --repeat 3` roda 8 tarefas (5 de UI + 3 de código) e grava evals/results/<ts>.jsonl", async () => {
    const counter = { calls: 0 };
    const ws = fakeWorkspaces();
    const out: string[] = [];
    const code = await evalCommand(["smoke", "--repeat", "3"], {
      evalsDir: EVALS,
      resultsDir: join(tmp, "results"),
      runAgent: fakeAgent(counter),
      workspaces: ws,
      now: () => new Date("2026-10-03T12:00:00Z"),
      log: (l) => out.push(l),
    });
    expect(code).toBe(0);
    expect(counter.calls).toBe(24);
    expect(ws.prepared).toBe(24);
    expect(ws.disposed).toBe(24);
    const files = readdirSync(join(tmp, "results")).filter((f) => f.endsWith(".jsonl"));
    expect(files).toEqual(["20261003T120000Z.jsonl"]);
    const lines = readFileSync(join(tmp, "results", files[0] ?? ""), "utf8")
      .trim()
      .split("\n");
    expect(lines).toHaveLength(24);
    const recs = lines.map((l) => JSON.parse(l) as Record<string, unknown>);
    for (const r of recs) for (const f of FIELDS) expect(r).toHaveProperty(f);
    expect(new Set(recs.map((r) => r.case)).size).toBe(8);
    // workspace vazio: nenhum oráculo endurecido passa (e o agente falso não decide nada)
    expect(recs.filter((r) => r.pass === true)).toEqual([]);
    expect(out.join("\n")).toContain("pass@1");
  }, 120_000);

  it("Q11.3: pass vem do exit do oráculo, não do que o agente diz", async () => {
    const evals = join(tmp, "evals");
    const c = join(evals, "s", "01-x");
    mkdirSync(c, { recursive: true });
    writeFileSync(join(c, "task.md"), "## Critérios\n");
    writeFileSync(join(c, "repo"), "r@abc\n");
    writeFileSync(join(c, "check.sh"), "test -f resolvido.txt\n");
    let n = 0;
    const agent: AgentRunner = async (_task, dir) => {
      n += 1;
      // o agente "jura" sucesso nas duas, mas só a segunda tentativa resolve de verdade
      if (n === 2) writeFileSync(join(dir, "resolvido.txt"), "ok");
      return {
        outcome: "completed",
        failureClass: null,
        usdEquivalent: 0,
        tokens: 10,
        tokensCached: 0,
        inputTokens: 10,
        iterations: 1,
        tools: {},
        runId: null,
      };
    };
    const out: string[] = [];
    await evalCommand(["s", "--repeat", "2"], {
      evalsDir: evals,
      resultsDir: join(tmp, "results"),
      runAgent: agent,
      workspaces: fakeWorkspaces(),
      now: () => new Date("2026-10-03T12:00:00Z"),
      log: (l) => out.push(l),
    });
    const file = readdirSync(join(tmp, "results")).find((f) => f.endsWith(".jsonl")) ?? "";
    const recs = readFileSync(join(tmp, "results", file), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { pass: boolean });
    expect(recs.map((r) => r.pass)).toEqual([false, true]);
  });

  it("Q59: a tentativa deixa o run, o diff e a saída do oráculo em results/<ts>/<runId>/", async () => {
    const evals = join(tmp, "evals");
    const c = join(evals, "s", "01-x");
    mkdirSync(c, { recursive: true });
    writeFileSync(join(c, "task.md"), "## Critérios\n");
    writeFileSync(join(c, "repo"), "r@abc\n");
    writeFileSync(join(c, "check.sh"), "echo 'FALHA C1 nada feito'; exit 1\n");
    const agent: AgentRunner = async (_task, dir) => {
      mkdirSync(join(dir, ".ai", "runs", "r-1"), { recursive: true });
      writeFileSync(join(dir, ".ai", "runs", "r-1", "events.jsonl"), '{"kind":"review"}\n');
      return {
        outcome: "completed",
        failureClass: null,
        usdEquivalent: 0,
        tokens: 10,
        tokensCached: 0,
        inputTokens: 10,
        iterations: 1,
        tools: {},
        runId: "r-1",
      };
    };
    await evalCommand(["s"], {
      evalsDir: evals,
      resultsDir: join(tmp, "results"),
      runAgent: agent,
      workspaces: fakeWorkspaces(),
      now: () => new Date("2026-10-03T12:00:00Z"),
      log: () => {},
    });
    const arch = join(tmp, "results", "20261003T120000Z", "r-1");
    expect(readFileSync(join(arch, "run", "events.jsonl"), "utf8")).toContain("review");
    expect(readFileSync(join(arch, "oracle.txt"), "utf8")).toContain("FALHA C1");
    expect(existsSync(join(arch, "diff.patch"))).toBe(true);
  });

  it("Q59/M2: o veredito do revisor vem do último evento review; aprovado + oráculo reprovado = falseApproval", async () => {
    const ev = (approved: boolean) => JSON.stringify({ kind: "review", approved, notes: "x" });
    expect(reviewVerdictFromEvents("")).toBeNull();
    expect(reviewVerdictFromEvents(`${ev(false)}\n${ev(true)}\n`)).toBe(true);
    expect(
      reviewVerdictFromEvents(
        `${ev(true)}\n{"kind":"tool_call","result":"review"}\n${ev(false)}\n`,
      ),
    ).toBe(false);

    const evals = join(tmp, "evals");
    const c = join(evals, "s", "01-x");
    mkdirSync(c, { recursive: true });
    writeFileSync(join(c, "task.md"), "## Critérios\n");
    writeFileSync(join(c, "repo"), "r@abc\n");
    writeFileSync(join(c, "check.sh"), "exit 1\n");
    const agent: AgentRunner = async () => ({
      outcome: "completed",
      failureClass: null,
      usdEquivalent: 0,
      tokens: 1,
      tokensCached: 0,
      inputTokens: 1,
      iterations: 1,
      tools: {},
      runId: null,
      reviewApproved: true,
    });
    const out: string[] = [];
    await evalCommand(["s"], {
      evalsDir: evals,
      resultsDir: join(tmp, "results"),
      runAgent: agent,
      workspaces: fakeWorkspaces(),
      now: () => new Date("2026-10-03T12:00:00Z"),
      log: (l) => out.push(l),
    });
    const rec = JSON.parse(
      readFileSync(join(tmp, "results", "20261003T120000Z.jsonl"), "utf8").trim(),
    ) as { falseApproval: boolean; pass: boolean };
    expect(rec).toMatchObject({ pass: false, falseApproval: true });
    expect(out.join("\n")).toContain("⚠ M2");
  });

  it("Q59/A70: o `hx run` filho herda o HX_RUN_TOKEN que o `hx eval` gravou no process.env (senão a trava o recusa)", async () => {
    // Fora do `bun test` o Bun.spawn sem `env` não vê mutação do process.env: roda num script à parte.
    const fake = join(tmp, "fake-cli.ts");
    writeFileSync(
      fake,
      'console.log("log");\nconsole.log(JSON.stringify({ runId: process.env.HX_RUN_TOKEN ?? "sem-token", outcome: "completed" }, null, 2));\n',
    );
    const agentTs = join(import.meta.dir, "..", "..", "src", "eval", "agent.ts");
    const script = join(tmp, "eval-like.ts");
    writeFileSync(
      script,
      `import { hxAgent } from ${JSON.stringify(agentTs)};\nprocess.env.HX_RUN_TOKEN = "token-do-eval";\nconst r = await hxAgent(${JSON.stringify(fake)})("tarefa", ${JSON.stringify(tmp)}, { ui: false });\nconsole.log(r.runId);\n`,
    );
    const { HX_RUN_TOKEN: _herdado, ...env } = process.env;
    const p = Bun.spawn(["bun", script], { cwd: tmp, env, stdout: "pipe", stderr: "pipe" });
    const [out] = await Promise.all([new Response(p.stdout).text(), p.exited]);
    expect(out.trim()).toBe("token-do-eval");
  });

  it("--agentic: o `hx run` de cada caso sai em modo agêntico (manager), para medir o que só o manager vê", async () => {
    const fake = join(tmp, "fake-cli-args.ts");
    writeFileSync(
      fake,
      'console.log(JSON.stringify({ runId: process.argv.includes("--agentic") ? "agentico" : "workflow", outcome: "completed" }, null, 2));\n',
    );
    const workflow = await hxAgent(fake)("tarefa", tmp, { ui: false });
    const agentic = await hxAgent(fake, { agentic: true })("tarefa", tmp, { ui: false });
    expect(workflow.runId).toBe("workflow");
    expect(agentic.runId).toBe("agentico");
  });

  it("E1.5: o resumo impresso traz tokens totais e wall_s por caso", async () => {
    const out: string[] = [];
    await evalCommand(["smoke", "--only", "01-visao-geral,06-plano-diario"], {
      evalsDir: EVALS,
      resultsDir: join(tmp, "results"),
      runAgent: fakeAgent({ calls: 0 }),
      workspaces: fakeWorkspaces(),
      now: () => new Date("2026-10-03T12:00:00Z"),
      log: (l) => out.push(l),
    });
    const text = out.join("\n");
    expect(text).toContain("tokens totais: 2000");
    expect(text).toMatch(/01-visao-geral: .*tokens médios 1000; wall_s médio/);
    expect(text).toMatch(/06-plano-diario: .*tokens médios 1000; wall_s médio/);
  }, 120_000);

  it("Q11.3: o veredito não chama LLM (contador = 0 durante o oráculo)", async () => {
    const counter = { calls: 0 };
    const realFetch = globalThis.fetch;
    let fetches = 0;
    globalThis.fetch = Object.assign(
      async (...a: Parameters<typeof fetch>) => {
        fetches += 1;
        return realFetch(...a);
      },
      { preconnect: realFetch.preconnect },
    );
    try {
      const suite = loadSuite(EVALS, "smoke");
      for (const c of suite.cases) {
        const before = counter.calls;
        const v = await runOracle(c.checkPath, tmp);
        expect(v.exit).not.toBe(0);
        expect(counter.calls).toBe(before);
      }
      expect(fetches).toBe(0);
    } finally {
      globalThis.fetch = realFetch;
    }
  }, 120_000);

  it("Q11.3: src/eval não importa o cliente de LLM nem usa fetch", () => {
    const dir = join(import.meta.dir, "..", "..", "src", "eval");
    for (const f of readdirSync(dir)) {
      const src = readFileSync(join(dir, f), "utf8");
      expect(src).not.toMatch(/kernel\/llm|fetch\(/);
    }
  });

  it("tarefas no formato TAREFA.md com repo@sha fixo", () => {
    const suite = loadSuite(EVALS, "smoke");
    expect(suite.cases.map((c) => c.id)).toEqual([
      "01-visao-geral",
      "02-programa",
      "03-sessoes",
      "04-revisoes",
      "05-simulados",
      "06-plano-diario",
      "07-fila-desempate",
      "08-fila-resumo",
    ]);
    for (const c of suite.cases) {
      expect(c.repo).toBe("os-study-planner");
      expect(c.sha).toMatch(/^[0-9a-f]{40}$/);
      for (const h of ["## Objetivo", "## Escopo", "## Critérios", "## Pronto quando"]) {
        expect(c.task).toContain(h);
      }
      expect(existsSync(c.checkPath)).toBe(true);
    }
  });

  it("lê report do hx e conta ERRO/BLOQUEADO por ferramenta nos eventos", () => {
    const stdout = `log\n[x] algo\n\n${JSON.stringify(
      {
        runId: "r1",
        outcome: "failed",
        failureClass: "agent",
        runDir: "/x",
        spend: { usdEquivalent: 0.25, tokens: 10, tokensCached: 4, inputTokens: 8, llmCalls: 3 },
      },
      null,
      2,
    )}\n`;
    const s = parseHxSummary(stdout);
    expect(s?.runId).toBe("r1");
    const events = [
      { kind: "tool_call", tool: "edit_file", result: "ERRO: 'old' não encontrado" },
      { kind: "tool_call", tool: "edit_file", result: "ok" },
      { kind: "tool_call", tool: "run_command", result: "BLOQUEADO: fora da lista" },
      { kind: "llm_call" },
    ]
      .map((e) => JSON.stringify(e))
      .join("\n");
    expect(toolStatsFromEvents(events)).toEqual({
      edit_file: { calls: 2, erro: 1, bloqueado: 0 },
      run_command: { calls: 1, erro: 0, bloqueado: 1 },
    });
  });

  it("conta os prefixos novos ERROR:/BLOCKED: e os legados ERRO/BLOQUEADO", () => {
    const events = [
      "ERROR: file not found: a.ts",
      "ERRO: arquivo não encontrado: a.ts",
      "ERROR: running 'x' failed: Error: boom",
      "BLOCKED: 'rm -rf /' is not in the allowlist",
      "BLOQUEADO por hook: vetado",
      "ok: a.ts edited",
      "exit=1\nERROR no prefix",
    ]
      .map((result) => JSON.stringify({ kind: "tool_call", tool: "t", result }))
      .join("\n");
    expect(toolStatsFromEvents(events)).toEqual({ t: { calls: 7, erro: 3, bloqueado: 2 } });
  });
});
