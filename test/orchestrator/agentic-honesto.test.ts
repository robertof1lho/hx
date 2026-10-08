// Trilha AG (SPEC-0013 Q52): no `--agentic`, o orçamento do gerente e dos filhos vem de
// `[budget_agentic]`, e o desfecho só é `completed` quando o commit final e o trabalho
// delegado deram certo. Evidência: run real `20261005T170638-8b305b` (observatório) —
// filhos parados por `maxLlmCalls` do `[budget]` normal e commit com "Author identity
// unknown", e mesmo assim `outcome = completed`.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import { LLMError, type LLMReply, type Message } from "../../src/kernel/llm.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";

const hasGit = !!Bun.which("git");

function git(args: string[], cwd: string): void {
  Bun.spawnSync(["git", ...args], { cwd, stdout: "ignore", stderr: "ignore" });
}

/** Projeto com gerente (delegate + commit) e um implementer que só lê. */
function projeto(toml: string, opts: { repo?: boolean } = {}): string {
  const d = mkdtempSync(join(tmpdir(), "hx-ag-honesto-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  writeFileSync(
    join(d, ".ai", "agents", "manager.md"),
    "---\nname: manager\ndescription: gerente\ntools: read_file, delegate, commit\n---\ngerente\n",
  );
  writeFileSync(
    join(d, ".ai", "agents", "implementer.md"),
    "---\nname: implementer\ndescription: implementa\ntools: read_file\n---\nimplementa\n",
  );
  writeFileSync(join(d, "a.txt"), "a");
  writeFileSync(
    join(d, "config.toml"),
    `[operations]\nbackend = "local"\n[models]\nmain = "fake/m"\n${toml}`,
  );
  if (opts.repo) {
    writeFileSync(join(d, ".gitignore"), ".ai/runs/\n");
    git(["init", "-q"], d);
    git(["config", "user.name", "t"], d);
    git(["config", "user.email", "t@t"], d);
    git(["add", "-A"], d);
    git(["commit", "-qm", "root"], d);
  }
  return d;
}

/** Passo do roteiro: a resposta, ou uma função (efeito no disco antes de responder). */
type Step = LLMReply | (() => LLMReply);

class FakeLLM {
  defaultModel = "fake/m";
  constructor(private script: Step[]) {}
  async complete(_m: Message[]) {
    const next = this.script.shift();
    if (!next) throw new Error("roteiro do LLM falso acabou");
    return typeof next === "function" ? next() : next;
  }
}

const reply = (o: Partial<LLMReply>): LLMReply => ({
  content: null,
  toolCalls: [],
  raw: null,
  usage: { inputTokens: 10, outputTokens: 2, costUsd: 0.01 },
  provider: null,
  ...o,
});
let seq = 0;
const call = (name: string, args: Record<string, unknown>): LLMReply =>
  reply({ toolCalls: [{ id: `c${++seq}`, name, arguments: JSON.stringify(args) }] });
const delegate = (task = "faça a parte") => call("delegate", { agent: "implementer", task });
const read = () => call("read_file", { path: "a.txt" });
const done = (text = "pronto") => reply({ content: text });

async function rodar(dir: string, script: Step[]) {
  const orch = await Orchestrator.create(await loadConfig(dir), { echo: false });
  orch.llm = new FakeLLM(script) as never;
  orch.rebuildRegistry();
  const summary = await orch.runAgentic("tarefa");
  const events = readFileSync(join(summary.runDir, "events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as Record<string, unknown>);
  const report = JSON.parse(readFileSync(join(summary.runDir, "report.json"), "utf8"));
  return { summary, events, report };
}

// ---- AG.1: orçamento agêntico para gerente e filhos ----------------------------------

test("AG.1 [budget] max_llm_calls=3 não para o filho quando [budget_agentic] é ilimitado", async () => {
  const dir = projeto("[budget]\nmax_llm_calls = 3\n[budget_agentic]\nmax_llm_calls = 0\n");
  // gerente delega; o filho faz 5 chamadas (4 leituras + fim); o gerente termina.
  const { summary, events } = await rodar(dir, [
    delegate(),
    read(),
    read(),
    read(),
    read(),
    done("feito pelo filho"),
    done(),
  ]);
  expect(events.filter((e) => e.kind === "budget_stop")).toEqual([]);
  const result = events.find((e) => e.kind === "tool_call" && e.tool === "delegate");
  expect(String(result?.result)).toContain("ok=true");
  expect(summary.outcome).toBe("completed");
});

test("AG.1 a fatia do filho sai de [budget_agentic] (USD), não de [budget]", async () => {
  const dir = projeto("[budget]\nmax_usd = 100\n[budget_agentic]\nmax_usd = 2\n");
  const { events } = await rodar(dir, [delegate(), done("ok"), done()]);
  const d = events.find((e) => e.kind === "delegate");
  // 30% de 2 USD, somado ao gasto do gerente até ali (1 chamada de 0,01)
  expect(Number(d?.childBudgetUsd)).toBeCloseTo(0.61, 5);
});

test("AG.1 o filho é parado pelo teto agêntico quando ele existe", async () => {
  const dir = projeto("[budget]\nmax_llm_calls = 0\n[budget_agentic]\nmax_llm_calls = 12\n");
  // fatia: max(3, floor(12 * 0.3)) = 3 chamadas a partir do gasto do gerente (1) → teto 4
  const { events } = await rodar(dir, [delegate(), read(), read(), read(), done()]);
  const stop = events.find((e) => e.kind === "budget_stop");
  expect(stop?.agent).toBe("implementer");
  expect(stop?.limit).toBe("maxLlmCalls");
});

// ---- AG.3: desfecho honesto -------------------------------------------------------------

// SPEC-0014 R1: sem portões o `commit` recusa; aqui o assunto é o git, então libera.
const NO_GATES_OK = "[validation]\nallow_no_gates = true\n";

test.skipIf(!hasGit)(
  "AG.3 commit que falha (git) → halted_commit_failed, classe env, no report e no evento",
  async () => {
    // repositório sem nada a commitar: `git commit` sai 1 (o mesmo caminho do "Author identity unknown")
    const dir = projeto(NO_GATES_OK, { repo: true });
    const { summary, events, report } = await rodar(dir, [
      call("commit", { message: "feat: x" }),
      done("entreguei"),
    ]);
    expect(summary.outcome).toBe("halted_commit_failed");
    expect(summary.failureClass).toBe("env");
    expect(report.outcome).toBe("halted_commit_failed");
    expect(report.failureClass).toBe("env");
    expect(report.incomplete.commit).toMatch(/git commit failed/);
    const end = events.find((e) => e.kind === "agentic_run_end");
    expect(end?.outcome).toBe("halted_commit_failed");
    expect(events.some((e) => e.kind === "commit_failed")).toBe(true);
  },
);

test.skipIf(!hasGit)(
  "AG.3 commit recusado pelos portões no fim → halted_commit_failed, classe agent",
  async () => {
    const dir = projeto('[[validation.gates]]\nname = "t"\ncmd = "false"\n', { repo: true });
    writeFileSync(join(dir, "b.txt"), "b");
    const { summary } = await rodar(dir, [call("commit", { message: "feat: x" }), done()]);
    expect(summary.outcome).toBe("halted_commit_failed");
    expect(summary.failureClass).toBe("agent");
  },
);

test.skipIf(!hasGit)("AG.3 commit que falhou e depois deu certo → completed", async () => {
  const dir = projeto(NO_GATES_OK, { repo: true });
  const { summary } = await rodar(dir, [
    call("commit", { message: "feat: nada" }), // nada a commitar → falha
    () => {
      writeFileSync(join(dir, "b.txt"), "b"); // o trabalho chega antes da 2ª tentativa
      return call("commit", { message: "feat: b" });
    },
    done(),
  ]);
  expect(summary.outcome).toBe("completed");
});

test.skipIf(!hasGit)("AG.3 todas as delegações ok e commit ok → completed", async () => {
  const dir = projeto(NO_GATES_OK, { repo: true });
  writeFileSync(join(dir, "b.txt"), "b"); // a mudança que o commit entrega
  const { summary, report } = await rodar(dir, [
    delegate(),
    done("feito"),
    call("commit", { message: "feat: b" }),
    done(),
  ]);
  expect(summary.outcome).toBe("completed");
  expect(summary.failureClass).toBeUndefined();
  expect(report.incomplete).toBeUndefined();
});

test("AG.3 delegação que falhou sem nova tentativa ok → halted_delegation_failed (budget)", async () => {
  // reproduz a evidência: filho parado por maxLlmCalls e o gerente encerra
  const dir = projeto("[budget_agentic]\nmax_llm_calls = 12\n");
  const { summary, report, events } = await rodar(dir, [
    delegate(),
    read(),
    read(),
    read(), // 4ª chamada estoura o teto do filho (4)
    done("parei"),
  ]);
  expect(summary.outcome).toBe("halted_delegation_failed");
  expect(summary.failureClass).toBe("budget");
  expect(report.incomplete.delegations).toEqual([
    { agent: "implementer", reason: "budget_exceeded" },
  ]);
  expect(events.some((e) => e.kind === "delegate_done" && e.ok === false)).toBe(true);
});

test("AG.3 delegação que falhou e nova tentativa ok do mesmo agente → completed", async () => {
  const dir = projeto("[budget_agentic]\nmax_llm_calls = 12\n");
  const { summary } = await rodar(dir, [
    delegate(),
    read(),
    read(),
    read(), // filho 1 estoura (teto 4)
    delegate("de novo, menor"),
    done("feito"), // filho 2 conclui
    done(),
  ]);
  expect(summary.outcome).toBe("completed");
});

// SPEC-0013 Q54.6: run real 20261005T203037-248ba4 (observatório) — o filho estourou com
// `LLMError: HTTP 429 … usage_limit_reached`, a ferramenta `delegate` virou `ERROR: running
// 'delegate' failed` sem `delegate_done`, e o run terminou `completed`.
const throwsLlm = (): LLMReply => {
  throw new LLMError('HTTP 429 do proxy: {"error":{"type":"usage_limit_reached"}}', 429, true);
};

test("Q54.6 delegação cujo filho lança → delegate_done ok=false e halted_delegation_failed", async () => {
  const dir = projeto("");
  const { summary, report, events } = await rodar(dir, [delegate(), throwsLlm, done("feito")]);
  expect(summary.outcome).toBe("halted_delegation_failed");
  expect(report.incomplete.delegations).toEqual([{ agent: "implementer", reason: "llm_error" }]);
  expect(events.find((e) => e.kind === "delegate_done")).toMatchObject({
    agent: "implementer",
    ok: false,
    reason: "llm_error",
  });
});

// Linha de status do implementer: `BLOCKED`/`NEEDS_CONTEXT` é trabalho não feito; o desfecho do
// run vê a falha (classe `agent`) até uma nova delegação ok do mesmo agente.
test("STATUS implementer BLOCKED sem nova tentativa ok → halted_delegation_failed (agent)", async () => {
  const dir = projeto("");
  const { summary, report } = await rodar(dir, [
    delegate(),
    done("BLOCKED\n## Notes\nfile outside Change"),
    done("parei"),
  ]);
  expect(summary.outcome).toBe("halted_delegation_failed");
  expect(summary.failureClass).toBe("agent");
  expect(report.incomplete.delegations).toEqual([
    { agent: "implementer", reason: "status_blocked" },
  ]);
});

test("STATUS NEEDS_CONTEXT respondido e nova delegação DONE → completed", async () => {
  const dir = projeto("");
  const { summary } = await rodar(dir, [
    delegate(),
    done("NEEDS_CONTEXT\nwhich table?"),
    delegate("a tabela é users"),
    done("DONE\n## Criteria\n| 1 | x | done | a.txt:1 |"),
    done(),
  ]);
  expect(summary.outcome).toBe("completed");
});

test("Q54.6 filho que lança e nova delegação ok do mesmo agente → completed", async () => {
  const dir = projeto("");
  const { summary } = await rodar(dir, [
    delegate(),
    throwsLlm,
    delegate("de novo"),
    done("feito"),
    done(),
  ]);
  expect(summary.outcome).toBe("completed");
});
