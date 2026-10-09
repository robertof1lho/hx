// ADR-0034 (R1/R7/R8 do desenho dos juízes): antes de um `--agentic` terminar `completed`, o
// orquestrador roda o `completion-judge` no workspace final. `INCOMPLETE` volta ao gerente uma
// vez; persistindo (ou `BLOCKED`, ou juiz que falha), o run termina `halted_incomplete`. O juiz
// nunca recebe o relato do gerente nem dos filhos; a lista de adulteração sai do diff, em código.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import { LLMError, type LLMReply, type Message } from "../../src/kernel/llm.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";

const hasGit = !!Bun.which("git");

const JUDGE_SCHEMA =
  '{"type":"object","required":["verdict","missing"],"properties":{"verdict":{"enum":["COMPLETE","INCOMPLETE","BLOCKED"]},"missing":{"type":"string"}}}';

function git(args: string[], cwd: string): void {
  Bun.spawnSync(["git", ...args], { cwd, stdout: "ignore", stderr: "ignore" });
}

/** Repo com gerente, implementer, reviewer e completion-judge; portão que sempre passa. */
function projeto(toml = ""): string {
  const d = mkdtempSync(join(tmpdir(), "hx-completion-"));
  const agents = join(d, ".ai", "agents");
  mkdirSync(agents, { recursive: true });
  writeFileSync(
    join(agents, "manager.md"),
    "---\nname: manager\ndescription: gerente\ntools: read_file, delegate, commit\n---\ngerente\n",
  );
  writeFileSync(
    join(agents, "implementer.md"),
    "---\nname: implementer\ndescription: implementa\ntools: read_file\n---\nimplementa\n",
  );
  writeFileSync(
    join(agents, "reviewer.md"),
    "---\nname: reviewer\ndescription: revisa\navoid_family: implementer\ntools: read_file\n---\nrevisa\n",
  );
  writeFileSync(
    join(agents, "completion-judge.md"),
    `---\nname: completion-judge\ndescription: juiz\navoid_family: implementer\ntools: read_file\nmax_iterations: 4\noutput_schema: ${JUDGE_SCHEMA}\n---\njuiz de conclusão\n`,
  );
  writeFileSync(join(d, "a.txt"), "a");
  writeFileSync(join(d, ".gitignore"), ".ai/runs/\n");
  writeFileSync(
    join(d, "config.toml"),
    `[operations]\nbackend = "local"\n[models]\nmain = "fake/m"\n[[validation.gates]]\nname = "t"\ncmd = "true"\n${toml}`,
  );
  git(["init", "-q"], d);
  git(["config", "user.name", "t"], d);
  git(["config", "user.email", "t@t"], d);
  git(["add", "-A"], d);
  git(["commit", "-qm", "root"], d);
  return d;
}

type Step = LLMReply | (() => LLMReply);

/** LLM roteirizado que guarda as mensagens de cada chamada (para inspecionar o prompt do juiz). */
class FakeLLM {
  defaultModel = "fake/m";
  calls: Message[][] = [];
  constructor(private script: Step[]) {}
  async complete(m: Message[]) {
    this.calls.push(m.map((x) => ({ ...x })));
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
const done = (text = "pronto") => reply({ content: text });
const judge = (verdict: string, missing = "") =>
  call("complete_task", { summary: JSON.stringify({ verdict, missing }) });

const NARRATIVA_FILHO = "IMPLEMENTER-NARRATIVE-7781 everything is done and tested";
const NARRATIVA_GERENTE = "MANAGER-CLAIM-4413 all criteria met";

/** Gerente delega (o filho escreve um teste e um arquivo), commita e encerra. */
function trabalho(dir: string): Step[] {
  return [
    call("delegate", { agent: "implementer", task: "faça a parte" }),
    () => {
      mkdirSync(join(dir, "test"), { recursive: true });
      writeFileSync(join(dir, "test", "a.test.ts"), 'test.skip("x", () => {});\n');
      writeFileSync(join(dir, "b.txt"), "b");
      return done(`DONE\n${NARRATIVA_FILHO}`);
    },
    call("commit", { message: "feat: b" }),
    done(NARRATIVA_GERENTE),
  ];
}

async function rodar(dir: string, script: Step[], task = "TAREFA-ORIGINAL crie b.txt") {
  const orch = await Orchestrator.create(await loadConfig(dir), { echo: false });
  const llm = new FakeLLM(script);
  orch.llm = llm as never;
  orch.rebuildRegistry();
  const summary = await orch.runAgentic(task);
  const events = readFileSync(join(summary.runDir, "events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as Record<string, unknown>);
  const report = JSON.parse(readFileSync(join(summary.runDir, "report.json"), "utf8"));
  return { summary, events, report, llm };
}

/** Texto inteiro de uma chamada (todas as mensagens). */
const textOf = (m: Message[]) => m.map((x) => String(x.content ?? "")).join("\n");
const judgeCalls = (llm: FakeLLM) =>
  llm.calls.filter((m) => String(m[0]?.content ?? "").includes("juiz de conclusão"));

test.skipIf(!hasGit)("C1: COMPLETE do juiz → completed", async () => {
  const dir = projeto();
  const { summary, events } = await rodar(dir, [...trabalho(dir), judge("COMPLETE")]);
  expect(summary.outcome).toBe("completed");
  expect(events.find((e) => e.kind === "completion_judge")?.verdict).toBe("COMPLETE");
});

test.skipIf(!hasGit)(
  "C2: o juiz recebe tarefa, Base e diff, nunca a narrativa dos agentes; adulteração calculada em código",
  async () => {
    const dir = projeto();
    const head = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: dir }).stdout.toString().trim();
    const { events, llm } = await rodar(dir, [...trabalho(dir), judge("COMPLETE")]);
    const [first] = judgeCalls(llm);
    expect(first).toBeDefined();
    const prompt = textOf(first ?? []);
    expect(prompt).toContain("TAREFA-ORIGINAL crie b.txt");
    expect(prompt).toContain(`Base: ${head}`);
    // o diff desde a base inclui o que o gerente já commitou
    expect(prompt).toContain("b.txt");
    expect(prompt).toContain("- test: test/a.test.ts");
    expect(prompt).toContain('added skip/only: test/a.test.ts: test.skip("x", () => {});');
    expect(prompt).not.toContain("IMPLEMENTER-NARRATIVE-7781");
    expect(prompt).not.toContain("MANAGER-CLAIM-4413");
    const tamper = events.find((e) => e.kind === "completion_tamper_check");
    expect(tamper?.base).toBe(head);
    expect(tamper?.files).toEqual([{ path: "test/a.test.ts", kind: "test" }]);
    expect((tamper?.skips as string[]).length).toBe(1);
  },
);

test.skipIf(!hasGit)(
  "C1: INCOMPLETE → follow-up ao gerente com o missing; INCOMPLETE de novo → halted_incomplete",
  async () => {
    const dir = projeto();
    const { summary, report, events, llm } = await rodar(dir, [
      ...trabalho(dir),
      judge("INCOMPLETE", "Add the README section MISSING-ITEM-55."),
      done("tentei de novo"), // turno de follow-up do gerente
      judge("INCOMPLETE", "Still missing MISSING-ITEM-55."),
    ]);
    expect(summary.outcome).toBe("halted_incomplete");
    expect(summary.failureClass).toBe("agent");
    expect(report.incomplete.judge).toEqual({
      verdict: "INCOMPLETE",
      missing: "Still missing MISSING-ITEM-55.",
    });
    expect(events.filter((e) => e.kind === "completion_followup")).toHaveLength(1);
    const followUp = llm.calls.find(
      (m) => !judgeCalls(llm).includes(m) && textOf(m).includes("[completion_judge]"),
    );
    expect(textOf(followUp ?? [])).toContain("Add the README section MISSING-ITEM-55.");
    expect(events.find((e) => e.kind === "agentic_run_end")?.outcome).toBe("halted_incomplete");
  },
);

test.skipIf(!hasGit)("C1: INCOMPLETE e, depois do follow-up, COMPLETE → completed", async () => {
  const dir = projeto();
  const { summary } = await rodar(dir, [
    ...trabalho(dir),
    judge("INCOMPLETE", "Do X."),
    done("fiz X"),
    judge("COMPLETE"),
  ]);
  expect(summary.outcome).toBe("completed");
});

test.skipIf(!hasGit)("C1: completion_followups = 0 → INCOMPLETE para direto", async () => {
  const dir = projeto("[agentic]\ncompletion_followups = 0\n");
  const { summary, events } = await rodar(dir, [...trabalho(dir), judge("INCOMPLETE", "Do X.")]);
  expect(summary.outcome).toBe("halted_incomplete");
  expect(events.some((e) => e.kind === "completion_followup")).toBe(false);
});

test.skipIf(!hasGit)("C1: BLOCKED → halted_incomplete sem follow-up", async () => {
  const dir = projeto();
  const { summary, report, events } = await rodar(dir, [
    ...trabalho(dir),
    judge("BLOCKED", "Criteria 1 and 2 contradict each other."),
  ]);
  expect(summary.outcome).toBe("halted_incomplete");
  expect(report.incomplete.judge.verdict).toBe("BLOCKED");
  expect(events.some((e) => e.kind === "completion_followup")).toBe(false);
});

test.skipIf(!hasGit)(
  "C1: juiz que falha (erro do provedor) não conclui — halted_incomplete, FAILED",
  async () => {
    const dir = projeto();
    const { summary, report } = await rodar(dir, [
      ...trabalho(dir),
      () => {
        throw new LLMError("BLOCKED: no model outside the implementer family", 503, false);
      },
    ]);
    expect(summary.outcome).toBe("halted_incomplete");
    expect(summary.failureClass).toBe("provider");
    expect(report.incomplete.judge.verdict).toBe("FAILED");
    expect(report.incomplete.judge.reason).toContain("BLOCKED:");
  },
);

test.skipIf(!hasGit)(
  "C1: juiz com saída fora do schema duas vezes → halted_incomplete, FAILED",
  async () => {
    const dir = projeto();
    const bad = () => call("complete_task", { summary: '{"verdict":"APPROVED"}' });
    const { summary, report } = await rodar(dir, [...trabalho(dir), bad(), bad()]);
    expect(summary.outcome).toBe("halted_incomplete");
    expect(report.incomplete.judge).toMatchObject({ verdict: "FAILED", reason: "output_schema" });
  },
);

// Run 20261009T002344-b53543: o juiz (gpt-oss no fallback) respondeu 14 vezes sem ferramenta e
// sem complete_task; o loop cutucava para sempre. Agora: 2 cutucadas e para, sem concluir.
test.skipIf(!hasGit)(
  "C1: juiz que só responde texto para no limite (stalled_no_tool_calls) e não conclui",
  async () => {
    const dir = projeto();
    const talk = () => done('{"verdict":"COMPLETE","missing":""}');
    const { summary, report, events, llm } = await rodar(dir, [
      ...trabalho(dir),
      talk(),
      talk(),
      talk(),
      talk(), // sobra: não pode ser consumida
    ]);
    expect(summary.outcome).toBe("halted_incomplete");
    expect(report.incomplete.judge).toMatchObject({
      verdict: "FAILED",
      reason: "stalled_no_tool_calls",
    });
    expect(judgeCalls(llm)).toHaveLength(3);
    expect(events.filter((e) => e.kind === "completion_nudge")).toHaveLength(2);
    expect(events.find((e) => e.kind === "agent_stalled")).toMatchObject({
      agent: "completion-judge",
      model: "fake/m",
      turns: 3,
    });
  },
);

test.skipIf(!hasGit)(
  "C1: completion-judge delegado pelo gerente que só responde texto → delegação falha, nunca COMPLETE",
  async () => {
    const dir = projeto("[agentic]\ncompletion_judge = false\n");
    const talk = () => done('{"verdict":"COMPLETE","missing":""}');
    const { summary, events } = await rodar(dir, [
      ...trabalho(dir).slice(0, 3),
      call("delegate", { agent: "completion-judge", task: "judge it" }),
      talk(),
      talk(),
      talk(),
      done(NARRATIVA_GERENTE),
    ]);
    const d = events.find((e) => e.kind === "delegate_done" && e.agent === "completion-judge");
    expect(d).toMatchObject({ ok: false, reason: "stalled_no_tool_calls" });
    expect(d?.verdict).toBeUndefined();
    expect(summary.outcome).not.toBe("completed");
  },
);

test.skipIf(!hasGit)("[agentic] completion_judge = false → o juiz não roda", async () => {
  const dir = projeto("[agentic]\ncompletion_judge = false\n");
  const { summary, events } = await rodar(dir, trabalho(dir));
  expect(summary.outcome).toBe("completed");
  expect(events.some((e) => e.kind === "completion_judge")).toBe(false);
});

test.skipIf(!hasGit)(
  "gap: REJECTED de um juiz delegado seguido de commit ok não termina completed",
  async () => {
    const dir = projeto("[agentic]\ncompletion_judge = false\n");
    writeFileSync(join(dir, "b.txt"), "b");
    const { summary, report, events } = await rodar(dir, [
      call("delegate", { agent: "reviewer", task: "revise" }),
      done("REJECTED\nfalta o teste"),
      call("commit", { message: "feat: b" }),
      done("entreguei"),
    ]);
    expect(events.find((e) => e.kind === "delegate_done")?.verdict).toBe("REJECTED");
    expect(summary.outcome).toBe("halted_incomplete");
    expect(report.incomplete.verdicts).toEqual([{ agent: "reviewer", verdict: "REJECTED" }]);
  },
);

test.skipIf(!hasGit)(
  "gap: INCOMPLETE de completion-judge delegado e depois COMPLETE dele → completed",
  async () => {
    const dir = projeto("[agentic]\ncompletion_judge = false\n");
    writeFileSync(join(dir, "b.txt"), "b");
    const { summary } = await rodar(dir, [
      call("delegate", { agent: "completion-judge", task: "julgue" }),
      judge("INCOMPLETE", "x"),
      call("delegate", { agent: "completion-judge", task: "julgue de novo" }),
      judge("COMPLETE"),
      call("commit", { message: "feat: b" }),
      done("entreguei"),
    ]);
    expect(summary.outcome).toBe("completed");
  },
);

test.skipIf(!hasGit)(
  "gap: relatório de implementer começando com REJECTED não vira veredito",
  async () => {
    const dir = projeto("[agentic]\ncompletion_judge = false\n");
    writeFileSync(join(dir, "b.txt"), "b");
    const { summary, events } = await rodar(dir, [
      call("delegate", { agent: "implementer", task: "x" }),
      done("Rejected the old approach; DONE otherwise"),
      call("commit", { message: "feat: b" }),
      done("entreguei"),
    ]);
    expect(events.find((e) => e.kind === "delegate_done")?.verdict).toBeUndefined();
    expect(summary.outcome).toBe("completed");
  },
);
