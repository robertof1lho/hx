import { expect, test } from "bun:test";
// paridade: reference/tests/test_compaction.py
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Spend } from "../../src/kernel/budget.ts";
import {
  type CompactionConfig,
  DEFAULT_COMPACTION,
  SUMMARIZER_SYSTEM,
  compact,
  microcompact,
  needsCompaction,
  needsMicrocompaction,
  openedSkills,
  touchedFiles,
  turnBoundaries,
} from "../../src/kernel/compaction.ts";
import { EventLog } from "../../src/kernel/events.ts";
import type { LLMReply, Message } from "../../src/kernel/llm.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "hx-compact-"));

const cfg = (o: Partial<CompactionConfig> = {}): CompactionConfig => ({
  enabled: true,
  thresholdTokens: 200_000,
  keepLastTurns: 6,
  summarizerModel: null,
  microThresholdTokens: 150_000,
  microPlaceholder: DEFAULT_COMPACTION.microPlaceholder,
  explorationNudgeAfter: 0,
  explorationStopAfter: 0,
  explorationNudge: "tool_result",
  ...o,
});

class FakeSummarizer {
  calls = 0;
  constructor(private summary = "resumo denso") {}
  async complete(): Promise<LLMReply> {
    this.calls += 1;
    return {
      content: this.summary,
      toolCalls: [],
      raw: null,
      usage: { inputTokens: 1000, outputTokens: 50, costUsd: 0.0002 },
      provider: null,
    };
  }
}

function turn(i: number, withTool = true): Message[] {
  if (!withTool) return [{ role: "assistant", content: `resposta final ${i}`, tool_calls: [] }];
  return [
    {
      role: "assistant",
      content: null,
      tool_calls: [{ id: `c${i}`, type: "function", function: { name: "grep", arguments: "{}" } }],
    },
    { role: "tool", tool_call_id: `c${i}`, name: "grep", content: `resultado ${i}` },
  ];
}

function buildMessages(nTurns: number): Message[] {
  const msgs: Message[] = [
    { role: "system", content: "prompt do sistema" },
    { role: "user", content: "tarefa original" },
  ];
  for (let i = 0; i < nTurns; i++) msgs.push(...turn(i));
  return msgs;
}

function validaParesToolCall(messages: Message[]): void {
  let pendentes = new Set<string>();
  for (const m of messages) {
    const tc = m.tool_calls as { id: string }[] | undefined;
    if (m.role === "assistant" && tc && tc.length > 0) {
      expect(pendentes.size).toBe(0); // novo turno começou com pendências do anterior
      pendentes = new Set(tc.map((c) => c.id));
    } else if (m.role === "tool") {
      const id = String((m as { tool_call_id?: string }).tool_call_id);
      expect(pendentes.has(id)).toBe(true); // tool_result órfão
      pendentes.delete(id);
    }
  }
  expect(pendentes.size).toBe(0); // tool_call sem tool_result — a próxima chamada à API quebraria
}

test("E1 — abaixo do teto não dispara", () => {
  expect(needsCompaction(50_000, cfg())).toBe(false);
});

test("E2 — acima do teto dispara", () => {
  expect(needsCompaction(250_000, cfg())).toBe(true);
});

test("E3 — desligado nunca dispara, mesmo com teto ínfimo", () => {
  expect(needsCompaction(999_999, cfg({ enabled: false, thresholdTokens: 1 }))).toBe(false);
});

test("E4 — turnBoundaries aponta para cada mensagem assistant", () => {
  expect(turnBoundaries(buildMessages(3).slice(2)).length).toBe(3);
});

test("E5 — compact preserva a cabeça (system + tarefa original)", async () => {
  const messages = buildMessages(10);
  const out = await compact(
    messages,
    new FakeSummarizer(),
    new Spend(),
    cfg({ keepLastTurns: 3 }),
    new EventLog(tmp(), { echo: false }),
    "x",
  );
  expect(out[0]).toBe(messages[0]);
  expect(out[1]).toBe(messages[1]);
});

test("E6 — compact preserva os últimos keepLastTurns turnos verbatim", async () => {
  const messages = buildMessages(10);
  const out = await compact(
    messages,
    new FakeSummarizer(),
    new Spend(),
    cfg({ keepLastTurns: 3 }),
    new EventLog(tmp(), { echo: false }),
    "x",
  );
  expect(out.slice(-6)).toEqual(messages.slice(-6)); // 3 turnos * 2 mensagens
});

test("E7 — compact nunca separa tool_call do seu tool_result", async () => {
  const out = await compact(
    buildMessages(15),
    new FakeSummarizer(),
    new Spend(),
    cfg({ keepLastTurns: 4 }),
    new EventLog(tmp(), { echo: false }),
    "x",
  );
  validaParesToolCall(out);
});

test("E8 — compact encolhe a lista e injeta o resumo", async () => {
  const messages = buildMessages(20);
  const out = await compact(
    messages,
    new FakeSummarizer(),
    new Spend(),
    cfg({ keepLastTurns: 5 }),
    new EventLog(tmp(), { echo: false }),
    "x",
  );
  expect(out.length).toBeLessThan(messages.length);
  expect(out.some((m) => String(m.content ?? "").includes("[summary of "))).toBe(true);
});

test("E9 — compact contabiliza a chamada de resumo no Spend", async () => {
  const spend = new Spend();
  await compact(
    buildMessages(10),
    new FakeSummarizer(),
    spend,
    cfg({ keepLastTurns: 2 }),
    new EventLog(tmp(), { echo: false }),
    "x",
  );
  expect(spend.llmCalls).toBe(1);
  expect(spend.inputTokens).toBe(1000);
});

test("E10 — compact não faz nada (nem chama o resumidor) se já cabe tudo na cauda", async () => {
  const messages = buildMessages(3);
  const fake = new FakeSummarizer();
  const out = await compact(
    messages,
    fake,
    new Spend(),
    cfg({ keepLastTurns: 10 }),
    new EventLog(tmp(), { echo: false }),
    "x",
  );
  expect(out).toBe(messages);
  expect(fake.calls).toBe(0);
});

test("E10b — compact emite compaction_skipped quando há poucos turnos", async () => {
  const runDir = tmp();
  await compact(
    buildMessages(3),
    new FakeSummarizer(),
    new Spend(),
    cfg({ keepLastTurns: 10 }),
    new EventLog(runDir, { echo: false }),
    "x",
  );
  expect(readFileSync(join(runDir, "events.jsonl"), "utf8")).toContain('"compaction_skipped"');
});

test("E10c — keepLastTurns <= 0 é clampado para 1: não cresce a lista, não chama o resumidor à toa", async () => {
  const messages = buildMessages(3); // 3 turnos → após clamp para keep=1, boundaries(3) > 1 → compacta 1 vez
  const fake = new FakeSummarizer();
  const out = await compact(
    messages,
    fake,
    new Spend(),
    cfg({ keepLastTurns: 0 }),
    new EventLog(tmp(), { echo: false }),
    "x",
  );
  expect(out.length).toBeLessThan(messages.length); // encolheu, não cresceu
  expect(fake.calls).toBe(1); // uma chamada de resumo (keep=1 mantém o último turno)
});

// --- SPEC-0004 §5.1/§5.2: microcompactação (D1–D5) e resumo em 6 seções (D6) ---

test("D1 — microcompactação não chama LLM (spend.llmCalls inalterado)", () => {
  const spend = new Spend();
  const before = spend.llmCalls;
  const out = microcompact(buildMessages(10), cfg({ keepLastTurns: 3 }));
  expect(out).not.toEqual(buildMessages(10));
  expect(spend.llmCalls).toBe(before);
});

test("D2 — microcompactação nunca separa tool_call do seu tool_result", () => {
  const out = microcompact(buildMessages(10), cfg({ keepLastTurns: 3 }));
  validaParesToolCall(out);
  expect(out.length).toBe(buildMessages(10).length);
});

test("D3 — cabeça e cauda (keepLastTurns) intactas por identidade", () => {
  const msgs = buildMessages(10);
  const out = microcompact(msgs, cfg({ keepLastTurns: 3 }));
  expect(out[0]).toBe(msgs[0]!);
  expect(out[1]).toBe(msgs[1]!);
  const tailStart = msgs.length - 6; // 3 turnos × (assistant + tool)
  for (let i = tailStart; i < msgs.length; i++) expect(out[i]).toBe(msgs[i]!);
  expect(out[tailStart - 1]!.content).toBe(DEFAULT_COMPACTION.microPlaceholder);
  expect(msgs[tailStart - 1]!.content).toBe("resultado 6"); // entrada não mutada
});

test("D4 — microcompactação é idempotente; placeholder não é re-elidido", () => {
  const c = cfg({ keepLastTurns: 3 });
  const once = microcompact(buildMessages(10), c);
  const twice = microcompact(once, c);
  expect(twice).toBe(once); // nada novo a elidir → devolve a mesma lista
});

test("D5 — tool_calls do assistente sobrevivem à elisão", () => {
  const msgs = buildMessages(10);
  const out = microcompact(msgs, cfg({ keepLastTurns: 3 }));
  msgs.forEach((m, i) => {
    if (m.role === "assistant") expect(out[i]!.tool_calls).toEqual(m.tool_calls);
  });
});

test("needsMicrocompaction respeita enabled, teto e 0 = desligado", () => {
  expect(needsMicrocompaction(160_000, cfg())).toBe(true);
  expect(needsMicrocompaction(100_000, cfg())).toBe(false);
  expect(needsMicrocompaction(160_000, cfg({ enabled: false }))).toBe(false);
  expect(needsMicrocompaction(999_999, cfg({ microThresholdTokens: 0 }))).toBe(false);
});

test("D6 — prompt do resumidor pede as 6 seções", () => {
  for (const rotulo of [
    "Goal",
    "Constraints and preferences",
    "Progress",
    "Key decisions (and why)",
    "Next steps",
    "Critical context",
  ]) {
    expect(SUMMARIZER_SYSTEM).toContain(rotulo);
  }
  // o resumidor sabe que o resumo substitui o histórico e é a memória de trabalho
  expect(SUMMARIZER_SYSTEM).toContain("REPLACES");
  expect(SUMMARIZER_SYSTEM).toContain("working memory");
});

// --- SPEC-0013 Q35: compactação que preserva o essencial ---

function turnTool(
  i: number,
  name: string,
  args: Record<string, unknown>,
  content: string,
): Message[] {
  return [
    {
      role: "assistant",
      content: null,
      tool_calls: [
        { id: `t${i}`, type: "function", function: { name, arguments: JSON.stringify(args) } },
      ],
    },
    { role: "tool", tool_call_id: `t${i}`, name, content },
  ];
}

function buildWith(extra: Message[][], nPlain = 8): Message[] {
  const msgs: Message[] = [
    { role: "system", content: "prompt do sistema" },
    { role: "user", content: "tarefa original" },
  ];
  for (const e of extra) msgs.push(...e);
  for (let i = 0; i < nPlain; i++) msgs.push(...turn(100 + i));
  return msgs;
}

test("Q35.1 — microcompact nunca elide o resultado de skill_open (grep do meio continua elidido)", () => {
  const msgs = buildWith([
    turnTool(1, "skill_open", { name: "tdd" }, "# SKILL: tdd\ncorpo do procedimento"),
    turnTool(2, "grep", { pattern: "x" }, "saída de grep"),
  ]);
  const out = microcompact(msgs, cfg({ keepLastTurns: 3 }));
  const skill = out.find((m) => m.role === "tool" && m.name === "skill_open");
  expect(skill?.content).toBe("# SKILL: tdd\ncorpo do procedimento");
  const grep = out.find((m) => m.role === "tool" && m.name === "grep" && m.tool_call_id === "t2");
  expect(grep?.content).toBe(DEFAULT_COMPACTION.microPlaceholder);
  validaParesToolCall(out);
});

test("Q35.1 — com só skill_open no meio, microcompact não muda nada", () => {
  const msgs = buildWith([], 0);
  for (let i = 0; i < 5; i++) {
    msgs.push(...turnTool(10 + i, "skill_open", { name: `s${i}` }, `corpo ${i}`));
  }
  expect(microcompact(msgs, cfg({ keepLastTurns: 2 }))).toBe(msgs);
});

test("Q35.1 — compact preserva o resultado de skill_open: microcompactação e depois compactação", async () => {
  const body = "# SKILL: tdd\ncorpo do procedimento Q35.1";
  const c = cfg({ keepLastTurns: 3 });
  const micro = microcompact(
    buildWith([
      turnTool(1, "skill_open", { name: "tdd" }, body),
      turnTool(2, "grep", { pattern: "x" }, "saída de grep"),
    ]),
    c,
  );
  const out = await compact(
    micro,
    new FakeSummarizer("resumo"),
    new Spend(),
    c,
    new EventLog(tmp(), { echo: false }),
    "x",
  );
  expect(String(out[2]!.content)).toContain(body);
  validaParesToolCall(out);
});

test("Q35.2 — o resumo traz 'Files touched' com os caminhos escritos/editados, sem duplicar", async () => {
  const msgs = buildWith([
    turnTool(1, "write_file", { path: "src/a.ts", content: "x" }, "ok: src/a.ts gravado"),
    turnTool(2, "edit_file", { path: "src/b.ts", old: "a", new: "b" }, "ok"),
    turnTool(3, "edit_file", { path: "src/a.ts", old: "a", new: "b" }, "ok"),
    turnTool(4, "read_file", { path: "src/lido.ts" }, "conteúdo"),
  ]);
  const out = await compact(
    msgs,
    new FakeSummarizer("resumo sem arquivos"),
    new Spend(),
    cfg({ keepLastTurns: 3 }),
    new EventLog(tmp(), { echo: false }),
    "x",
  );
  const summary = String(out[2]!.content);
  expect(summary).toContain("resumo sem arquivos");
  expect(summary).toContain("Files touched");
  expect(summary).toContain("src/a.ts");
  expect(summary).toContain("src/b.ts");
  expect(summary).not.toContain("src/lido.ts");
  expect(summary.split("src/a.ts").length - 1).toBe(1);
});

test("Q35.2 — sem escrita no trecho resumido, não há seção 'Files touched'", async () => {
  const out = await compact(
    buildMessages(10),
    new FakeSummarizer(),
    new Spend(),
    cfg({ keepLastTurns: 3 }),
    new EventLog(tmp(), { echo: false }),
    "x",
  );
  expect(String(out[2]!.content)).not.toContain("Files touched");
});

test("Q35.2 — a lista de arquivos tocados sobrevive à re-compactação do resumo", async () => {
  const c = cfg({ keepLastTurns: 3 });
  const log = new EventLog(tmp(), { echo: false });
  const first = await compact(
    buildWith([turnTool(1, "write_file", { path: "src/a.ts", content: "x" }, "ok")]),
    new FakeSummarizer("r1"),
    new Spend(),
    c,
    log,
    "x",
  );
  const grown = [...first];
  for (let i = 0; i < 8; i++) grown.push(...turn(200 + i));
  const second = await compact(grown, new FakeSummarizer("r2"), new Spend(), c, log, "x");
  expect(String(second[2]!.content)).toContain("src/a.ts");
});

/** Roda `fn` com HX_LOG_PAYLOADS no valor dado (undefined = ausente) e restaura. */
async function withPayloads(value: string | undefined, fn: () => Promise<void>): Promise<void> {
  const prev = process.env.HX_LOG_PAYLOADS;
  if (value === undefined) Reflect.deleteProperty(process.env, "HX_LOG_PAYLOADS");
  else process.env.HX_LOG_PAYLOADS = value;
  try {
    await fn();
  } finally {
    if (prev === undefined) Reflect.deleteProperty(process.env, "HX_LOG_PAYLOADS");
    else process.env.HX_LOG_PAYLOADS = prev;
  }
}

test("Q35.3/Q09 — sem HX_LOG_PAYLOADS o history-<n>.jsonl guarda só metadados (contagens, hashes, arquivos tocados)", async () => {
  await withPayloads(undefined, async () => {
    const runDir = tmp();
    const log = new EventLog(runDir, { echo: false });
    const msgs = buildWith([
      turnTool(1, "read_file", { path: "conf/app.ini" }, "conteudo-lido-do-arquivo-q35"),
      turnTool(2, "write_file", { path: "src/novo.ts" }, "ok"),
    ]);
    await compact(msgs, new FakeSummarizer(), new Spend(), cfg({ keepLastTurns: 3 }), log, "x");
    const body = readFileSync(join(runDir, "history-1.jsonl"), "utf8");
    expect(body).not.toContain("conteudo-lido-do-arquivo-q35");
    expect(body).not.toContain("prompt do sistema");
    expect(body).not.toContain("tarefa original");
    const lines = body
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    const header = lines[0]!;
    expect(header.payloads).toBe(false);
    expect(header.messages).toBe(msgs.length);
    expect(header.touchedFiles).toEqual(["src/novo.ts"]);
    expect(String(header.sha256)).toMatch(/^[0-9a-f]{64}$/);
    const perMsg = lines.slice(1);
    expect(perMsg.length).toBe(msgs.length);
    const tool = perMsg.find((m) => m.name === "read_file")!;
    expect(tool.role).toBe("tool");
    expect(tool.chars).toBe("conteudo-lido-do-arquivo-q35".length);
    expect(String(tool.sha256)).toMatch(/^[0-9a-f]{64}$/);
    const ev = readFileSync(join(runDir, "events.jsonl"), "utf8");
    expect(ev).toContain("history-1.jsonl");
    expect(ev).toContain('"historyPayloads":false');
  });
});

test("Q35.3 — transcript pré-resumo gravado em history-<n>.jsonl, redigido e com n crescente (HX_LOG_PAYLOADS=1)", async () => {
  const runDir = tmp();
  const segredo = "segredo-super-longo-q35-xyz";
  process.env.HX_Q35_TEST_SECRET = segredo;
  const prevPayloads = process.env.HX_LOG_PAYLOADS;
  process.env.HX_LOG_PAYLOADS = "1";
  try {
    const log = new EventLog(runDir, { echo: false });
    const msgs = buildWith([
      turnTool(1, "run_command", { command: "echo" }, `saída com ${segredo}`),
    ]);
    await compact(msgs, new FakeSummarizer(), new Spend(), cfg({ keepLastTurns: 3 }), log, "x");
    await compact(msgs, new FakeSummarizer(), new Spend(), cfg({ keepLastTurns: 3 }), log, "x");
    const first = readFileSync(join(runDir, "history-1.jsonl"), "utf8");
    expect(existsSync(join(runDir, "history-2.jsonl"))).toBe(true);
    const lines = first
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Message);
    expect(lines.length).toBe(msgs.length);
    expect(lines[0]!.content).toBe("prompt do sistema");
    expect(first).not.toContain(segredo);
    expect(first).toContain("[redacted]");
    expect(readFileSync(join(runDir, "events.jsonl"), "utf8")).toContain("history-1.jsonl");
  } finally {
    Reflect.deleteProperty(process.env, "HX_Q35_TEST_SECRET");
    if (prevPayloads === undefined) Reflect.deleteProperty(process.env, "HX_LOG_PAYLOADS");
    else process.env.HX_LOG_PAYLOADS = prevPayloads;
  }
});

test("Q35.3 — sem compactação (poucos turnos) não grava history", async () => {
  const runDir = tmp();
  await compact(
    buildMessages(3),
    new FakeSummarizer(),
    new Spend(),
    cfg({ keepLastTurns: 10 }),
    new EventLog(runDir, { echo: false }),
    "x",
  );
  expect(existsSync(join(runDir, "history-1.jsonl"))).toBe(false);
});

// --- Trilha S5: skill aberta sobrevive à compactação completa ---

const SKILL_BODY = `# SKILL: tdd\n(origem: x)\n\n${"passo do procedimento\n".repeat(60)}FIMDASKILL`;

test("S5.3 — compact re-injeta o corpo integral da skill aberta (skill_open) que estava no meio", async () => {
  const out = await compact(
    buildWith([
      turnTool(1, "skill_open", { name: "tdd" }, SKILL_BODY),
      turnTool(2, "grep", { pattern: "x" }, "saída de grep"),
    ]),
    new FakeSummarizer("resumo curto"),
    new Spend(),
    cfg({ keepLastTurns: 3 }),
    new EventLog(tmp(), { echo: false }),
    "x",
  );
  expect(out.some((m) => m.tool_call_id === "t1")).toBe(false); // o turno foi resumido
  const text = out.map((m) => String(m.content ?? "")).join("\n");
  expect(text).toContain(SKILL_BODY);
  expect(text).not.toContain("saída de grep");
  validaParesToolCall(out);
});

test("S5.3 — skill reaberta não duplica e sobrevive à re-compactação", async () => {
  const c = cfg({ keepLastTurns: 3 });
  const log = new EventLog(tmp(), { echo: false });
  const first = await compact(
    buildWith([
      turnTool(1, "skill_open", { name: "tdd" }, SKILL_BODY),
      turnTool(2, "skill_open", { name: "tdd" }, SKILL_BODY),
    ]),
    new FakeSummarizer("r1"),
    new Spend(),
    c,
    log,
    "x",
  );
  const grown = [...first];
  for (let i = 0; i < 8; i++) grown.push(...turn(200 + i));
  const second = await compact(grown, new FakeSummarizer("r2"), new Spend(), c, log, "x");
  const text = second.map((m) => String(m.content ?? "")).join("\n");
  expect(text.split("FIMDASKILL").length - 1).toBe(1);
  expect(text).toContain(SKILL_BODY);
});

test("S5.3 — a skill preservada vai num bloco <open_skill key=...> e resultado ERROR: não é preservado", async () => {
  const out = await compact(
    buildWith([
      turnTool(1, "skill_open", { name: "tdd" }, SKILL_BODY),
      turnTool(2, "skill_open", { name: "nada" }, "ERROR: skill 'nada' does not exist."),
    ]),
    new FakeSummarizer("r"),
    new Spend(),
    cfg({ keepLastTurns: 3 }),
    new EventLog(tmp(), { echo: false }),
    "x",
  );
  const summary = String(out[2]!.content);
  expect(summary).toContain('<open_skill key="tdd">');
  expect(summary).toContain("</open_skill>");
  expect(summary).not.toContain('key="nada"');
});

test("resumo legado em português (sessão retomada) ainda é lido: arquivos tocados e skill", () => {
  const legacy: Message = {
    role: "user",
    content:
      "[resumo de 9 mensagens anteriores, compactadas automaticamente]\nr\n\nArquivos tocados: src/velho.ts\n\n" +
      'Skills abertas (procedimento integral, preservado da compactação):\n<skill_aberta chave="adr">\ncorpo adr\n</skill_aberta>',
  };
  expect(touchedFiles([legacy])).toEqual(["src/velho.ts"]);
  expect(openedSkills([legacy]).get("adr")).toBe("corpo adr");
});
