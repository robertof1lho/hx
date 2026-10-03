// SPEC-0013 Q11.1 e Q11.3: hx eval roda a suíte e grava JSONL; o veredito não chama LLM.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evalCommand } from "../../src/cli-commands/eval.ts";
import { parseHxSummary, toolStatsFromEvents } from "../../src/eval/agent.ts";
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

/** "LLM falso": conta chamadas e, no caso 05, resolve a tarefa escrevendo o arquivo. */
function fakeAgent(counter: { calls: number }): AgentRunner {
  return async (task, workdir) => {
    counter.calls += 1;
    expect(task).toContain("## Critérios");
    if (task.includes("05 Simulados")) {
      const { mkdirSync } = await import("node:fs");
      mkdirSync(join(workdir, "src", "rooms"), { recursive: true });
      writeFileSync(
        join(workdir, "src", "rooms", "Simulados.tsx"),
        '<table><th scope="col"/></table><div role="progressbar"/>',
      );
    }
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
  it("Q11.1: `hx eval smoke --repeat 3` roda 5 tarefas e grava evals/results/<ts>.jsonl", async () => {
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
    expect(counter.calls).toBe(15);
    expect(ws.prepared).toBe(15);
    expect(ws.disposed).toBe(15);
    const files = readdirSync(join(tmp, "results"));
    expect(files).toEqual(["20261003T120000Z.jsonl"]);
    const lines = readFileSync(join(tmp, "results", files[0] ?? ""), "utf8")
      .trim()
      .split("\n");
    expect(lines).toHaveLength(15);
    const recs = lines.map((l) => JSON.parse(l) as Record<string, unknown>);
    for (const r of recs) for (const f of FIELDS) expect(r).toHaveProperty(f);
    expect(new Set(recs.map((r) => r.case)).size).toBe(5);
    expect(recs.filter((r) => r.pass === true).map((r) => r.case)).toEqual([
      "05-simulados",
      "05-simulados",
      "05-simulados",
    ]);
    expect(out.join("\n")).toContain("pass@1");
  });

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
  });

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
});
