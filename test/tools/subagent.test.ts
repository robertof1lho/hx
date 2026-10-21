import { expect, test } from "bun:test";
// paridade: reference/tests/test_subagent.py (parcial)
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Spend, childBudgetFrom, defaultBudget } from "../../src/kernel/budget.ts";
import { EventLog } from "../../src/kernel/events.ts";
import type { LLMReply, Message } from "../../src/kernel/llm.ts";
import { AgentLoop } from "../../src/kernel/loop.ts";
import type { AgentProfile } from "../../src/subagents/profiles.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import {
  BLOCKED_INFERRED_NOTE,
  FAILED_NOTE,
  firstSentence,
  parseReportStatus,
  subagentTools,
  targetListing,
} from "../../src/tools/subagent.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "hx-sa-"));
const textReply = (content: string): LLMReply => ({
  content,
  toolCalls: [],
  raw: null,
  usage: { inputTokens: 5, outputTokens: 2, costUsd: 0 },
  provider: null,
});
class FakeLLM {
  defaultModel = "m";
  constructor(private script: LLMReply[]) {}
  async complete(_m: Message[]) {
    return this.script.shift()!;
  }
}
const prof = (name: string, over: Partial<AgentProfile> = {}): AgentProfile => ({
  name,
  description: `perfil ${name}`,
  model: null,
  tools: [],
  systemPrompt: "s",
  maxIterations: 3,
  runtime: "model",
  eagerSkills: [],
  ...over,
});

function deps(over: Record<string, unknown> = {}) {
  return {
    llm: new FakeLLM([textReply("achei o arquivo X")]),
    log: new EventLog(tmp(), { echo: false }),
    spend: new Spend(),
    budget: defaultBudget(),
    depth: 0,
    profiles: { main: prof("main"), researcher: prof("researcher") },
    toolRegistry: new ToolRegistry(),
    skillsTools: [],
    ...over,
  };
}

test("delegate roda o loop-filho e devolve só o relatório", async () => {
  const [delegate] = subagentTools(deps());
  const out = await delegate!.fn({ agent: "researcher", task: "ache o X" });
  expect(out).toContain("[report from researcher | ok=true | iterations=1]");
  expect(out).toContain("achei o arquivo X");
});

test("delegate: agente desconhecido vira ERRO", async () => {
  const [delegate] = subagentTools(deps());
  expect(await delegate!.fn({ agent: "ninguem", task: "x" })).toMatch(/^ERROR: agent 'ninguem'/);
});

test("delegate: main não é delegável", async () => {
  const [delegate] = subagentTools(deps());
  expect(await delegate!.fn({ agent: "main", task: "x" })).toMatch(/^ERROR: agent 'main'/);
});

test("delegate: profundidade máxima bloqueia", async () => {
  const [delegate] = subagentTools(deps({ depth: 2 }));
  expect(await delegate!.fn({ agent: "researcher", task: "x" })).toMatch(/^BLOCKED:/);
});

const delegateEvent = async (log: EventLog) =>
  (await Bun.file(log.path).text())
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as Record<string, unknown>)
    .find((e) => e.kind === "delegate");

test("Q15.1: delegate.childBudgetUsd = maxUsd do runner filho", async () => {
  const log = new EventLog(tmp(), { echo: false });
  const spend = new Spend();
  spend.usd = 1; // com gasto prévio, childBudgetFrom difere de childBudget
  const budget = defaultBudget({ maxUsd: 10 });
  const [delegate] = subagentTools(deps({ log, spend, budget }));
  await delegate!.fn({ agent: "researcher", task: "x" });
  expect((await delegateEvent(log))?.childBudgetUsd).toBe(
    childBudgetFrom(budget, spend, 0.3).maxUsd,
  );

  // com runnerFactory, vale o teto que o runner devolvido carrega
  const log2 = new EventLog(tmp(), { echo: false });
  const [d2] = subagentTools(
    deps({
      log: log2,
      runnerFactory: () => ({
        budget: { ...budget, maxUsd: 0.42 },
        run: async () => ({ ok: true, output: "o", iterations: 1, reason: "" }),
      }),
    }),
  );
  await d2!.fn({ agent: "researcher", task: "x" });
  expect((await delegateEvent(log2))?.childBudgetUsd).toBe(0.42);
});

// --- Q34: saída estruturada de subagente -------------------------------------

const SCHEMA = {
  type: "object",
  properties: { verdict: { type: "string", enum: ["ok", "falha"] }, score: { type: "integer" } },
  required: ["verdict", "score"],
  additionalProperties: false,
};
const completeCall = (summary: string): LLMReply => ({
  content: null,
  toolCalls: [
    { id: `c${Math.random()}`, name: "complete_task", arguments: JSON.stringify({ summary }) },
  ],
  raw: null,
  usage: { inputTokens: 5, outputTokens: 2, costUsd: 0 },
  provider: null,
});
const eventKinds = async (log: EventLog) =>
  (await Bun.file(log.path).text())
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as Record<string, unknown>)
    .map((e) => e.kind);

function structuredDeps(script: LLMReply[], seen: Message[][] = []) {
  const llm = {
    defaultModel: "m",
    async complete(m: Message[]) {
      seen.push(structuredClone(m));
      return script.shift()!;
    },
  };
  return deps({
    llm,
    profiles: { main: prof("main"), rev: prof("rev", { outputSchema: SCHEMA }) },
  });
}

test("Q34.1: perfil com output_schema termina com complete_task validado", async () => {
  const d = structuredDeps([completeCall('{"verdict":"ok","score":3}')]);
  const [delegate] = subagentTools(d);
  const out = await delegate!.fn({ agent: "rev", task: "revise" });
  expect(out).toContain("[report from rev | ok=true | iterations=1]");
  expect(out.split("\n").slice(1).join("\n")).toBe('{"verdict":"ok","score":3}');
});

test("Q34.1: o schema chega ao modelo no prompt do sistema", async () => {
  const seen: Message[][] = [];
  const [delegate] = subagentTools(
    structuredDeps([completeCall('{"verdict":"ok","score":1}')], seen),
  );
  await delegate!.fn({ agent: "rev", task: "revise" });
  const sys = String(seen[0]![0]!.content);
  expect(sys).toContain("complete_task");
  expect(sys).toContain('"verdict"');
});

test("Q34.1: erro de schema gera no máximo 1 nudge e o conserto é aceito", async () => {
  const seen: Message[][] = [];
  const d = structuredDeps(
    [
      completeCall('{"verdict":"talvez","score":"x"}'),
      completeCall('{"verdict":"falha","score":0}'),
    ],
    seen,
  );
  const [delegate] = subagentTools(d);
  const out = await delegate!.fn({ agent: "rev", task: "revise" });
  expect(out).toContain("ok=true");
  expect(out).toContain('{"verdict":"falha","score":0}');
  expect((await eventKinds(d.log)).filter((k) => k === "structured_nudge")).toHaveLength(1);
  // o nudge nomeia o campo inválido e continua a mesma conversa
  const last = seen[1]!.at(-1)!;
  expect(String(last.content)).toContain("$.verdict");
  expect(seen[1]!.length).toBeGreaterThan(seen[0]!.length);
});

test("Q34.1: segundo erro de schema NÃO gera novo nudge — falha explícita", async () => {
  const d = structuredDeps([completeCall("não é json"), completeCall('{"verdict":"ok"}')]);
  const [delegate] = subagentTools(d);
  const out = await delegate!.fn({ agent: "rev", task: "revise" });
  expect(out).toContain("ok=false");
  expect(out).toContain("output_schema");
  expect(out).toContain("$.score");
  expect((await eventKinds(d.log)).filter((k) => k === "structured_nudge")).toHaveLength(1);
});

test("Q34.1: saída em cerca ```json é aceita", async () => {
  const d = structuredDeps([completeCall('```json\n{"verdict":"ok","score":2}\n```')]);
  const [delegate] = subagentTools(d);
  const out = await delegate!.fn({ agent: "rev", task: "revise" });
  expect(out).toContain("ok=true");
  expect(out).toContain('{"verdict":"ok","score":2}');
});

test("Q34.1: perfil sem output_schema segue devolvendo texto livre", async () => {
  const [delegate] = subagentTools(deps());
  const out = await delegate!.fn({ agent: "researcher", task: "x" });
  expect(out).toContain("achei o arquivo X");
});

// Linha de status do implementer: a primeira linha do relatório é exatamente um token.
const statusDeps = (report: string) => {
  const log = new EventLog(tmp(), { echo: false });
  return deps({
    log,
    llm: new FakeLLM([textReply(report)]),
    profiles: { main: prof("main"), implementer: prof("implementer") },
  });
};
const doneEvent = async (log: EventLog) =>
  (await Bun.file(log.path).text())
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as Record<string, unknown>)
    .find((e) => e.kind === "delegate_done");

test("STATUS: BLOCKED na 1ª linha → ok=false com o status exposto e a nota de falha", async () => {
  const d = statusDeps("BLOCKED\n## Notes\nthe test contradicts Keep");
  const [delegate] = subagentTools(d);
  const out = await delegate!.fn({ agent: "implementer", task: "x" });
  expect(out).toContain("[report from implementer | ok=false | status=BLOCKED | iterations=1]");
  expect(out).toContain(FAILED_NOTE);
  expect(await doneEvent(d.log)).toMatchObject({
    ok: false,
    status: "BLOCKED",
    reason: "status_blocked",
  });
});

test("STATUS: NEEDS_CONTEXT → ok=false; DONE e DONE_WITH_CONCERNS seguem ok=true", async () => {
  const nc = statusDeps("NEEDS_CONTEXT\nwhich API version?");
  const [d1] = subagentTools(nc);
  expect(await d1!.fn({ agent: "implementer", task: "x" })).toContain(
    "ok=false | status=NEEDS_CONTEXT",
  );
  expect(await doneEvent(nc.log)).toMatchObject({ ok: false, reason: "status_needs_context" });
  for (const s of ["DONE", "DONE_WITH_CONCERNS"]) {
    const d = statusDeps(`${s}\n## Criteria\n| 1 | x | done | a.ts:1 |`);
    const [del] = subagentTools(d);
    const out = await del!.fn({ agent: "implementer", task: "x" });
    expect(out).toContain(`ok=true | status=${s} |`);
    expect(out).not.toContain(FAILED_NOTE);
    expect(await doneEvent(d.log)).toMatchObject({ ok: true, status: s });
  }
});

test("STATUS: sem linha de status (ou token com prefixo/markdown) o relatório segue como hoje", async () => {
  for (const report of ["achei o arquivo X", "BLOCKED: maximum depth", "**BLOCKED**\nx", "DONE."]) {
    const d = statusDeps(report);
    const [delegate] = subagentTools(d);
    const out = await delegate!.fn({ agent: "implementer", task: "x" });
    expect(out.split("\n")[0]).toBe("[report from implementer | ok=true | iterations=1]");
    expect(await doneEvent(d.log)).not.toHaveProperty("status");
  }
});

test("STATUS: parseReportStatus lê só a 1ª linha não vazia, exata", () => {
  expect(parseReportStatus("DONE\nrest")).toBe("DONE");
  expect(parseReportStatus("\n  BLOCKED  \nrest")).toBe("BLOCKED");
  expect(parseReportStatus("text\nBLOCKED")).toBeUndefined();
  expect(parseReportStatus("done")).toBeUndefined();
  expect(parseReportStatus("")).toBeUndefined();
});

// Tarefa J: filho que terminou "bem" mas teve as edições vetadas e não mudou nada é BLOCKED.
const call = (id: string, name: string, args: Record<string, unknown>): LLMReply => ({
  ...textReply(""),
  toolCalls: [{ id, name, arguments: JSON.stringify(args) }],
});
/** `edit_file`/`write_file` falsos; a permissão veta `docs/adr/**` e `.env`. */
function gatedDeps(script: LLMReply[]) {
  const log = new EventLog(tmp(), { echo: false });
  const spend = new Spend();
  const budget = defaultBudget();
  const written: string[] = [];
  const fsTool = (name: string) => ({
    name,
    description: name,
    parameters: { type: "object", properties: { path: { type: "string" } } },
    mutates: true,
    writesFiles: true,
    fn: (a: Record<string, unknown>) => {
      written.push(String(a.path));
      return `ok: ${String(a.path)}`;
    },
  });
  const reader = {
    name: "read_file",
    description: "r",
    parameters: { type: "object", properties: {} },
    mutates: false,
    fn: () => "conteúdo",
  };
  const vetado = (p: string) => p.startsWith("docs/adr/") || p === ".env";
  const permissions = {
    check: (_tool: string, args: Record<string, unknown>) =>
      vetado(String(args.path ?? ""))
        ? ({ allow: false, result: "BLOCKED: protected path" } as const)
        : ({ allow: true } as const),
  };
  const llm = new FakeLLM(script);
  const d = deps({
    log,
    spend,
    budget,
    llm,
    profiles: {
      main: prof("main"),
      curator: prof("curator", {
        tools: ["read_file", "edit_file", "write_file"],
        maxIterations: 8,
      }),
    },
    toolRegistry: new ToolRegistry([fsTool("edit_file"), fsTool("write_file"), reader]),
    runnerFactory: () => new AgentLoop(llm, log, spend, budget, { depth: 1, permissions }),
  });
  return { d, log, written };
}
const ADR_TASK = "Amend docs/adr/0008-x.md: add the Consequences section.";

test("J1: filho com edições vetadas e sem mudança → ok=false status=BLOCKED com os alvos", async () => {
  const { d, log, written } = gatedDeps([
    call("1", "edit_file", { path: "docs/adr/0008-x.md", old: "a", new: "b" }),
    call("2", "edit_file", { path: "docs/adr/0008-x.md", old: "c", new: "d" }),
    textReply("Não consegui alterar o ADR-0008. As edições voltaram BLOCKED."),
  ]);
  const [delegate] = subagentTools(d);
  const out = await delegate!.fn({ agent: "curator", task: ADR_TASK });
  expect(written).toEqual([]);
  expect(out.split("\n")[0]).toBe(
    "[report from curator | ok=false | status=BLOCKED | blocked=docs/adr/0008-x.md | iterations=3]",
  );
  expect(out).toContain(BLOCKED_INFERRED_NOTE);
  expect(out).toContain(FAILED_NOTE);
  expect(await doneEvent(log)).toMatchObject({
    ok: false,
    status: "BLOCKED",
    reason: "tool_calls_blocked",
    blocked: ["docs/adr/0008-x.md"],
  });
});

test("J1: mudou outro arquivo, mas o caminho pedido na tarefa ficou vetado → BLOCKED", async () => {
  const { d, log } = gatedDeps([
    call("1", "edit_file", { path: "docs/adr/0008-x.md" }),
    call("2", "write_file", { path: "docs/notes.md" }),
    textReply("Escrevi a proposta em docs/notes.md."),
  ]);
  const [delegate] = subagentTools(d);
  const out = await delegate!.fn({ agent: "curator", task: ADR_TASK });
  expect(out).toContain("ok=false | status=BLOCKED | blocked=docs/adr/0008-x.md |");
  expect(await doneEvent(log)).toMatchObject({ ok: false, blocked: ["docs/adr/0008-x.md"] });
});

test("J2: a linha de status explícita vence o rastro (e BLOCKED explícito leva os alvos)", async () => {
  const concerns = gatedDeps([
    call("1", "edit_file", { path: "docs/adr/0008-x.md" }),
    textReply("DONE_WITH_CONCERNS\nA proposta ficou no relatório."),
  ]);
  const [d1] = subagentTools(concerns.d);
  const out = await d1!.fn({ agent: "curator", task: ADR_TASK });
  expect(out.split("\n")[0]).toBe(
    "[report from curator | ok=true | status=DONE_WITH_CONCERNS | iterations=2]",
  );
  expect(await doneEvent(concerns.log)).toMatchObject({ ok: true, status: "DONE_WITH_CONCERNS" });

  const blocked = gatedDeps([
    call("1", "edit_file", { path: "docs/adr/0008-x.md" }),
    textReply("BLOCKED\nprotected path"),
  ]);
  const [d2] = subagentTools(blocked.d);
  const out2 = await d2!.fn({ agent: "curator", task: ADR_TASK });
  expect(out2.split("\n")[0]).toBe(
    "[report from curator | ok=false | status=BLOCKED | blocked=docs/adr/0008-x.md | iterations=2]",
  );
  expect(out2).not.toContain(BLOCKED_INFERRED_NOTE);
  expect(await doneEvent(blocked.log)).toMatchObject({
    ok: false,
    status: "BLOCKED",
    reason: "status_blocked",
    blocked: ["docs/adr/0008-x.md"],
  });
});

test("J2: filho bem-sucedido segue ok=true (sem veto, veto de leitura, veto contornado)", async () => {
  const cases: [string, LLMReply[]][] = [
    ["Fix docs/guide.md.", [call("1", "edit_file", { path: "docs/guide.md" }), textReply("feito")]],
    ["Read the config.", [call("1", "read_file", { path: ".env" }), textReply("li o resto")]],
    [
      "Write the ADR proposal anywhere.",
      [
        call("1", "edit_file", { path: "docs/adr/0008-x.md" }),
        call("2", "write_file", { path: "docs/adr-0008-proposta.md" }),
        textReply("feito, em outro arquivo"),
      ],
    ],
  ];
  for (const [task, script] of cases) {
    const { d, log } = gatedDeps(script);
    const [delegate] = subagentTools(d);
    const out = await delegate!.fn({ agent: "curator", task });
    expect(out.split("\n")[0]).toMatch(/^\[report from curator \| ok=true \| iterations=\d\]$/);
    const done = await doneEvent(log);
    expect(done).toMatchObject({ ok: true });
    expect(done).not.toHaveProperty("status");
    expect(done).not.toHaveProperty("blocked");
  }
});

test("G1: firstSentence fica com a 1ª frase e corta em palavra inteira acima de 200 caracteres", () => {
  expect(firstSentence("Reads code - quotes file:line. Use when a lookup is needed.")).toBe(
    "Reads code - quotes file:line.",
  );
  expect(firstSentence("Writes docs/ pages.\nUse when x.")).toBe("Writes docs/ pages.");
  expect(firstSentence("no period at all")).toBe("no period at all");
  const longa = `${"word ".repeat(60).trim()}. Use when y.`;
  const cortada = firstSentence(longa);
  expect(cortada.length).toBeLessThanOrEqual(200);
  expect(cortada.endsWith("word…")).toBe(true);
});

test("G1: targetListing tira main, manager, onboarder e selection-judge e ordena por nome", () => {
  const ps = Object.fromEntries(
    ["reader", "main", "manager", "onboarder", "selection-judge", "implementer"].map((n) => [
      n,
      prof(n),
    ]),
  );
  expect(targetListing(ps)).toBe("- implementer: perfil implementer\n- reader: perfil reader");
  expect(targetListing({})).toBe("(none)");
});
