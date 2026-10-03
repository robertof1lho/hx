import { expect, test } from "bun:test";
// paridade: reference/tests/test_loop_steering.py (parcial), test_loop_budget.py
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Spend, defaultBudget } from "../../src/kernel/budget.ts";
import { DEFAULT_COMPACTION } from "../../src/kernel/compaction.ts";
import { EventLog } from "../../src/kernel/events.ts";
import { LLMError, type LLMReply, type Message } from "../../src/kernel/llm.ts";
import { AgentLoop } from "../../src/kernel/loop.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "hx-"));
const reply = (o: Partial<LLMReply>): LLMReply => ({
  content: null,
  toolCalls: [],
  raw: null,
  usage: { inputTokens: 10, outputTokens: 2, costUsd: 0 },
  provider: null,
  ...o,
});
const profile = (maxIterations = 5) => ({
  name: "t",
  description: "d",
  model: null,
  tools: [],
  systemPrompt: "s",
  maxIterations,
  runtime: "model",
  eagerSkills: [],
});
class FakeLLM {
  seen: Message[][] = [];
  constructor(private script: LLMReply[]) {}
  async complete(messages: Message[]) {
    this.seen.push(structuredClone(messages));
    return this.script.shift()!;
  }
}

test("encerra quando o modelo devolve texto sem tool call", async () => {
  const llm = new FakeLLM([reply({ content: "pronto" })]);
  const loop = new AgentLoop(
    llm,
    new EventLog(tmp(), { echo: false }),
    new Spend(),
    defaultBudget(),
  );
  const r = await loop.run(profile(), new ToolRegistry(), "faça");
  expect(r.ok).toBe(true);
  expect(r.output).toBe("pronto");
  expect(r.reason).toBe("completed");
});

test("LLMError emite contexto da chamada antes de propagar", async () => {
  const seen: Record<string, unknown>[] = [];
  const llm = {
    async complete() {
      throw new LLMError("rate limit");
    },
  };
  const loop = new AgentLoop(
    llm,
    new EventLog(tmp(), { echo: false, subscribers: [(event) => seen.push(event)] }),
    new Spend(),
    defaultBudget(),
  );

  await expect(loop.run(profile(), new ToolRegistry(), "faça")).rejects.toThrow("rate limit");
  expect(seen.find((event) => event.kind === "llm_error")).toMatchObject({
    agent: "t",
    iteration: 1,
    model: null,
    message: "rate limit",
    inputMessages: 2,
  });
});

test("erro de ferramenta vira texto, nao derruba o loop", async () => {
  const reg = new ToolRegistry();
  reg.add({
    name: "boom",
    description: "d",
    parameters: { type: "object", properties: {} },
    fn: () => {
      throw new Error("x");
    },
  });
  const llm = new FakeLLM([
    reply({ toolCalls: [{ id: "1", name: "boom", arguments: "{}" }] }),
    reply({ content: "segui" }),
  ]);
  const loop = new AgentLoop(
    llm,
    new EventLog(tmp(), { echo: false }),
    new Spend(),
    defaultBudget(),
  );
  const r = await loop.run(profile(), reg, "faça");
  expect(r.ok).toBe(true);
  const toolMsg = llm.seen[1]!.find((m) => m.role === "tool");
  expect(String(toolMsg?.content)).toMatch(/^ERRO ao executar 'boom'/);
});

test("llm_call carrega as tool calls completas (id, nome, argumentos)", async () => {
  const seen: Record<string, unknown>[] = [];
  const reg = new ToolRegistry();
  reg.add({
    name: "noop",
    description: "d",
    parameters: { type: "object", properties: {} },
    fn: () => "ok",
  });
  const llm = new FakeLLM([
    reply({ toolCalls: [{ id: "c1", name: "noop", arguments: '{"a":1}' }] }),
    reply({ content: "fim" }),
  ]);
  const loop = new AgentLoop(
    llm,
    new EventLog(tmp(), { echo: false, subscribers: [(event) => seen.push(event)] }),
    new Spend(),
    defaultBudget(),
  );
  await loop.run(profile(), reg, "faça");
  expect(seen.find((e) => e.kind === "llm_call")?.toolCallDetails).toEqual([
    { id: "c1", name: "noop", arguments: '{"a":1}' },
  ]);
});

test("llm_call registra o modelo que respondeu (fallback), não o pedido", async () => {
  const seen: Record<string, unknown>[] = [];
  const llm = new FakeLLM([reply({ content: "ok", model: "fallback-x" })]);
  const loop = new AgentLoop(
    llm,
    new EventLog(tmp(), { echo: false, subscribers: [(event) => seen.push(event)] }),
    new Spend(),
    defaultBudget(),
  );
  await loop.run({ ...profile(), model: "pedido-y" }, new ToolRegistry(), "faça");
  expect(seen.find((e) => e.kind === "llm_call")?.model).toBe("fallback-x");
});

test("continueFrom: continua de um historico dado, ignora task", async () => {
  const llm = new FakeLLM([reply({ content: "ok" })]);
  const loop = new AgentLoop(
    llm,
    new EventLog(tmp(), { echo: false }),
    new Spend(),
    defaultBudget(),
  );
  const hist: Message[] = [
    { role: "system", content: "s" },
    { role: "user", content: "turno anterior" },
  ];
  await loop.run(profile(), new ToolRegistry(), "", { continueFrom: hist });
  expect(llm.seen[0]!.some((m) => m.content === "turno anterior")).toBe(true);
  expect(llm.seen[0]!.some((m) => m.content === "")).toBe(false);
});

test("orcamento estoura e o loop para com reason budget_exceeded", async () => {
  const llm = new FakeLLM(
    Array.from({ length: 10 }, () =>
      reply({
        toolCalls: [{ id: "x", name: "noop", arguments: "{}" }],
        usage: { inputTokens: 1000, outputTokens: 200, costUsd: 0.2 },
      }),
    ),
  );
  const reg = new ToolRegistry();
  reg.add({
    name: "noop",
    description: "d",
    parameters: { type: "object", properties: {} },
    fn: () => "ok",
  });
  const loop = new AgentLoop(
    llm,
    new EventLog(tmp(), { echo: false }),
    new Spend(),
    defaultBudget({ maxUsd: 0.35 }),
  );
  const r = await loop.run(profile(10), reg, "loop");
  expect(r.reason).toBe("budget_exceeded");
  expect(r.iterations).toBeLessThanOrEqual(4);
});

test("budget_warning: emite uma vez ao cruzar warnUsd, loop segue até o fim normal", async () => {
  const runDir = tmp();
  const script = [
    reply({
      toolCalls: [{ id: "1", name: "noop", arguments: "{}" }],
      usage: { inputTokens: 10, outputTokens: 2, costUsd: 0.06 },
    }),
    reply({
      toolCalls: [{ id: "2", name: "noop", arguments: "{}" }],
      usage: { inputTokens: 10, outputTokens: 2, costUsd: 0.06 },
    }),
    reply({ content: "pronto", usage: { inputTokens: 10, outputTokens: 2, costUsd: 0.06 } }),
  ];
  const reg = new ToolRegistry();
  reg.add({
    name: "noop",
    description: "d",
    parameters: { type: "object", properties: {} },
    fn: () => "ok",
  });
  const loop = new AgentLoop(
    new FakeLLM(script),
    new EventLog(runDir, { echo: false }),
    new Spend(),
    defaultBudget({ warnUsd: 0.1, maxUsd: 10 }),
  );
  const r = await loop.run(profile(5), reg, "x");
  expect(r.reason).toBe("completed"); // não parou
  const events = readFileSync(join(runDir, "events.jsonl"), "utf8");
  const warns = events.split("\n").filter((l) => l.includes('"budget_warning"'));
  expect(warns.length).toBe(1); // cruzou 0.1 na 2ª iteração (0.12), só 1 evento apesar da 3ª também estar acima
  expect(warns[0]).toContain('"limit":"warnUsd"');
});

test("hook BEFORE_LLM_CALL pode transformar as mensagens; AFTER_TOOL_CALL o resultado", async () => {
  const { HookRegistry, BEFORE_LLM_CALL, AFTER_TOOL_CALL } = await import(
    "../../src/hooks/registry.ts"
  );
  const hooks = new HookRegistry();
  let sawSystem = "";
  hooks.on(BEFORE_LLM_CALL, (msgs: unknown) => {
    const m = msgs as { role: string; content: string }[];
    sawSystem = m[0]?.content ?? "";
    return msgs;
  });
  hooks.on(AFTER_TOOL_CALL, (r: unknown) => `${String(r)} [filtrado]`);
  const reg = new ToolRegistry();
  reg.add({
    name: "echo",
    description: "d",
    parameters: { type: "object", properties: {} },
    fn: () => "eco",
  });
  const llm = new FakeLLM([
    reply({ toolCalls: [{ id: "1", name: "echo", arguments: "{}" }] }),
    reply({ content: "fim" }),
  ]);
  const loop = new AgentLoop(
    llm,
    new EventLog(tmp(), { echo: false }),
    new Spend(),
    defaultBudget(),
    {
      hooks,
    },
  );
  await loop.run(profile(), reg, "faça");
  expect(sawSystem).toBe("s");
  const toolMsg = llm.seen[1]!.find((m) => m.role === "tool");
  expect(String(toolMsg?.content)).toBe("eco [filtrado]");
});

test("portão que nega bloqueia a ferramenta — ela NUNCA executa", async () => {
  const { HookRegistry, BEFORE_TOOL_CALL, AFTER_TOOL_CALL } = await import(
    "../../src/hooks/registry.ts"
  );
  const hooks = new HookRegistry();
  hooks.on(BEFORE_TOOL_CALL, (name: string) =>
    name === "perigo" ? { allow: false, arguments: null, reason: "vetado" } : null,
  );
  // paridade loop.py::_execute_tool_call — o aviso de bloqueio NÃO passa pelo
  // filtro AFTER_TOOL_CALL; uma ferramenta que executa, sim.
  hooks.on(AFTER_TOOL_CALL, (r: unknown) => `${String(r)} [FILTERED]`);
  let executou = false;
  const reg = new ToolRegistry();
  reg.add({
    name: "perigo",
    description: "d",
    parameters: { type: "object", properties: {} },
    fn: () => {
      executou = true;
      return "rodou";
    },
  });
  reg.add({
    name: "ok",
    description: "d",
    parameters: { type: "object", properties: {} },
    fn: () => "rodou-ok",
  });
  const llm = new FakeLLM([
    reply({
      toolCalls: [
        { id: "1", name: "perigo", arguments: "{}" },
        { id: "2", name: "ok", arguments: "{}" },
      ],
    }),
    reply({ content: "fim" }),
  ]);
  const spend = new Spend();
  const loop = new AgentLoop(llm, new EventLog(tmp(), { echo: false }), spend, defaultBudget(), {
    hooks,
  });
  await loop.run(profile(), reg, "faça");
  expect(executou).toBe(false);
  expect(spend.toolCalls).toBe(1); // só a `ok` conta (paridade loop.py:175)
  const toolMsgs = llm.seen[1]!.filter((m) => m.role === "tool");
  const blocked = toolMsgs.find((m) => m.tool_call_id === "1");
  const ran = toolMsgs.find((m) => m.tool_call_id === "2");
  expect(String(blocked?.content)).toBe("BLOQUEADO por hook: vetado"); // sem [FILTERED]
  expect(String(ran?.content)).toBe("rodou-ok [FILTERED]"); // filtro aplicado à que executou
});

test("cancel abortado → reason interrupted, LLM nunca é chamado, evento interrupted", async () => {
  const runDir = tmp();
  const llm = new FakeLLM([reply({ content: "nunca chega" })]);
  const loop = new AgentLoop(
    llm,
    new EventLog(runDir, { echo: false }),
    new Spend(),
    defaultBudget(),
    {
      cancel: { aborted: true },
    },
  );
  const r = await loop.run(profile(), new ToolRegistry(), "faça");
  expect(r.reason).toBe("interrupted");
  expect(r.ok).toBe(false);
  expect(r.output).toBe("interrompido pelo usuário");
  expect(llm.seen.length).toBe(0);
  expect(readFileSync(join(runDir, "events.jsonl"), "utf8")).toContain('"interrupted"');
});

test("steering: dreno na fronteira vira mensagem [steering] + evento steering_injected", async () => {
  const runDir = tmp();
  const steering = {
    q: ["mude o rumo"],
    drain(): string[] {
      return this.q.splice(0);
    },
  };
  const llm = new FakeLLM([reply({ content: "ok" })]);
  const loop = new AgentLoop(
    llm,
    new EventLog(runDir, { echo: false }),
    new Spend(),
    defaultBudget(),
    {
      steering,
    },
  );
  await loop.run(profile(), new ToolRegistry(), "tarefa");
  const sent = llm.seen[0]!;
  expect(sent.some((m) => m.role === "user" && m.content === "[steering] mude o rumo")).toBe(true);
  expect(readFileSync(join(runDir, "events.jsonl"), "utf8")).toContain('"steering_injected"');
  expect(steering.q.length).toBe(0);
});

test("onChunk é repassado ao complete()", async () => {
  const seen: unknown[] = [];
  const llm = {
    async complete(_m: unknown, _t: unknown, _model: unknown, onChunk?: unknown) {
      seen.push(onChunk);
      return reply({ content: "ok" });
    },
  };
  const fn = (_d: string): void => {};
  const loop = new AgentLoop(
    llm as never,
    new EventLog(tmp(), { echo: false }),
    new Spend(),
    defaultBudget(),
    { onChunk: fn },
  );
  await loop.run(profile(), new ToolRegistry(), "faça");
  expect(seen[0]).toBe(fn);
});

test("usage_estimated: emitido quando o reply veio de stream sem usage", async () => {
  const runDir = tmp();
  const llm = new FakeLLM([reply({ content: "ok", raw: { usageEstimated: true } })]);
  const loop = new AgentLoop(
    llm,
    new EventLog(runDir, { echo: false }),
    new Spend(),
    defaultBudget(),
    {
      onChunk: () => {},
    },
  );
  await loop.run(profile(), new ToolRegistry(), "faça");
  expect(readFileSync(join(runDir, "events.jsonl"), "utf8")).toContain('"usage_estimated"');
});

test("mutated: false até uma tool com efeito write (mutates + ok:) executar", async () => {
  const reg = new ToolRegistry();
  reg.add({
    name: "w",
    description: "d",
    parameters: { type: "object", properties: {} },
    mutates: true,
    fn: () => "ok: escrito",
  });
  const llm = new FakeLLM([
    reply({ toolCalls: [{ id: "1", name: "w", arguments: "{}" }] }),
    reply({ content: "fim" }),
  ]);
  const loop = new AgentLoop(
    llm,
    new EventLog(tmp(), { echo: false }),
    new Spend(),
    defaultBudget(),
  );
  expect(loop.mutated).toBe(false);
  await loop.run(profile(), reg, "faça");
  expect(loop.mutated).toBe(true);
});

test("mutated: continua false com tool sem mutates; reset a cada run()", async () => {
  const reg = new ToolRegistry();
  reg.add({
    name: "r",
    description: "d",
    parameters: { type: "object", properties: {} },
    fn: () => "lido",
  });
  const llm = new FakeLLM([
    reply({ toolCalls: [{ id: "1", name: "r", arguments: "{}" }] }),
    reply({ content: "fim" }),
    reply({ content: "segundo run" }),
  ]);
  const loop = new AgentLoop(
    llm,
    new EventLog(tmp(), { echo: false }),
    new Spend(),
    defaultBudget(),
  );
  await loop.run(profile(), reg, "faça");
  expect(loop.mutated).toBe(false);
  loop.mutated = true; // sujeira de um turno anterior
  await loop.run(profile(), new ToolRegistry(), "outro");
  expect(loop.mutated).toBe(false); // run() resetou
});

test("E11 — AgentLoop compacta sozinho ao ultrapassar o teto (ponta a ponta)", async () => {
  const runDir = tmp();
  const reg = new ToolRegistry();
  reg.add({
    name: "grep",
    description: "busca",
    parameters: { type: "object", properties: {} },
    fn: () => "achou algo",
  });

  class ScriptedLLM {
    defaultModel = "fake";
    calls: number[] = [];
    async complete(messages: Message[]) {
      this.calls.push(messages.length);
      const n = this.calls.length;
      if (n <= 3) {
        return reply({
          toolCalls: [{ id: `c${n}`, name: "grep", arguments: "{}" }],
          usage: { inputTokens: 300_000, outputTokens: 50, costUsd: 0.01 },
        });
      }
      return reply({
        content: "terminei",
        usage: { inputTokens: 500, outputTokens: 50, costUsd: 0.001 },
      });
    }
  }

  const llm = new ScriptedLLM();
  const loop = new AgentLoop(
    llm,
    new EventLog(runDir, { echo: false }),
    new Spend(),
    defaultBudget(),
    {
      compaction: {
        ...DEFAULT_COMPACTION,
        enabled: true,
        thresholdTokens: 200_000,
        keepLastTurns: 1,
        summarizerModel: null,
      },
    },
  );
  const r = await loop.run(profile(8), reg, "tarefa");
  expect(r.ok).toBe(true);
  // uma chamada posterior enviou menos mensagens que o pico das 3 primeiras
  expect(Math.min(...llm.calls.slice(2))).toBeLessThan(Math.max(...llm.calls.slice(0, 3)));
  expect(readFileSync(join(runDir, "events.jsonl"), "utf8")).toContain('"context_compacted"');
});

test("compaction: teto NÃO cruzado → nenhuma chamada de resumo (default config)", async () => {
  const spend = new Spend();
  const llm = new FakeLLM([
    reply({ content: "pronto", usage: { inputTokens: 100, outputTokens: 10, costUsd: 0 } }),
  ]);
  // sem opts.compaction → usa DEFAULT_COMPACTION (threshold 200_000)
  const loop = new AgentLoop(llm, new EventLog(tmp(), { echo: false }), spend, defaultBudget());
  await loop.run(profile(), new ToolRegistry(), "faça");
  expect(spend.llmCalls).toBe(1); // só a chamada do loop, zero de resumo
});

// Regressão: run 20260916T000755-e0ecc2 — needsCompaction() só é checado
// ANTES da PRÓXIMA chamada (reativo). Um único tool-result gigante entrava
// inteiro no histórico e só estourava a chamada seguinte, tarde demais.
// Este guard corta o resultado de uma ferramenta ANTES de messages.push(),
// mesmo sem compactação ter sido acionada.
test("tool-result individualmente gigante é truncado antes de entrar no histórico", async () => {
  const reg = new ToolRegistry();
  const enorme = "z".repeat(500_000); // bem acima do MAX_TOOL_RESULT_CHARS
  reg.add({
    name: "grep",
    description: "d",
    parameters: { type: "object", properties: {} },
    fn: () => enorme,
  });
  const llm = new FakeLLM([
    reply({ toolCalls: [{ id: "1", name: "grep", arguments: "{}" }] }),
    reply({ content: "fim" }),
  ]);
  const loop = new AgentLoop(
    llm,
    new EventLog(tmp(), { echo: false }),
    new Spend(),
    defaultBudget(),
  );
  await loop.run(profile(), reg, "faça");
  const toolMsg = llm.seen[1]!.find((m) => m.role === "tool");
  const content = String(toolMsg?.content);
  expect(content.length).toBeLessThan(enorme.length);
  expect(content).toContain("truncado");
});

test("tool-result dentro do limite passa intacto (sem truncar)", async () => {
  const reg = new ToolRegistry();
  reg.add({
    name: "grep",
    description: "d",
    parameters: { type: "object", properties: {} },
    fn: () => "achou algo pequeno",
  });
  const llm = new FakeLLM([
    reply({ toolCalls: [{ id: "1", name: "grep", arguments: "{}" }] }),
    reply({ content: "fim" }),
  ]);
  const loop = new AgentLoop(
    llm,
    new EventLog(tmp(), { echo: false }),
    new Spend(),
    defaultBudget(),
  );
  await loop.run(profile(), reg, "faça");
  const toolMsg = llm.seen[1]!.find((m) => m.role === "tool");
  expect(String(toolMsg?.content)).toBe("achou algo pequeno");
});

test("compaction: enabled=false → nunca compacta mesmo muito acima do teto", async () => {
  const reg = new ToolRegistry();
  reg.add({
    name: "noop",
    description: "d",
    parameters: { type: "object", properties: {} },
    fn: () => "ok",
  });
  const spend = new Spend();
  const llm = new FakeLLM([
    reply({
      toolCalls: [{ id: "1", name: "noop", arguments: "{}" }],
      usage: { inputTokens: 500_000, outputTokens: 10, costUsd: 0 },
    }),
    reply({ content: "fim" }),
  ]);
  const loop = new AgentLoop(llm, new EventLog(tmp(), { echo: false }), spend, defaultBudget(), {
    compaction: {
      ...DEFAULT_COMPACTION,
      enabled: false,
      thresholdTokens: 1,
      microThresholdTokens: 1,
    },
  });
  await loop.run(profile(), reg, "faça");
  expect(spend.llmCalls).toBe(2); // 2 chamadas do loop, zero de resumo
});

// SPEC-0004 §4 "Ordem no AgentLoop.run": entre o teto micro e o cheio, elide
// saídas de ferramenta antigas sem chamar LLM.
test("microcompactação no loop: entre os tetos elide sem resumo e emite evento", async () => {
  const runDir = tmp();
  const reg = new ToolRegistry();
  reg.add({
    name: "grep",
    description: "d",
    parameters: { type: "object", properties: {} },
    fn: () => "saida grande",
  });
  const usage = { inputTokens: 160_000, outputTokens: 10, costUsd: 0 };
  const llm = new FakeLLM([
    reply({ toolCalls: [{ id: "1", name: "grep", arguments: "{}" }], usage }),
    reply({ toolCalls: [{ id: "2", name: "grep", arguments: "{}" }], usage }),
    reply({ content: "fim" }),
  ]);
  const spend = new Spend();
  const loop = new AgentLoop(llm, new EventLog(runDir, { echo: false }), spend, defaultBudget(), {
    compaction: { ...DEFAULT_COMPACTION, keepLastTurns: 1 },
  });
  const r = await loop.run(profile(), reg, "faça");
  expect(r.ok).toBe(true);
  expect(spend.llmCalls).toBe(3); // nenhuma chamada de resumo
  const last = llm.seen[2]!;
  expect(last.find((m) => m.tool_call_id === "1")?.content).toBe(
    DEFAULT_COMPACTION.microPlaceholder,
  );
  expect(last.find((m) => m.tool_call_id === "2")?.content).toBe("saida grande"); // cauda
  expect(readFileSync(join(runDir, "events.jsonl"), "utf8")).toContain('"context_microcompacted"');
});

function semToolCallsOrfaos(messages: Message[]): boolean {
  const results = new Set(messages.filter((m) => m.role === "tool").map((m) => m.tool_call_id));
  return messages.every(
    (m) =>
      m.role !== "assistant" ||
      !Array.isArray(m.tool_calls) ||
      (m.tool_calls as { id: string }[]).every((c) => results.has(c.id)),
  );
}

// Débito #10: hook lançando NO MEIO do loop de tools deixava um assistant com
// tool_calls sem os role:"tool" correspondentes em loop.messages — e é essa
// lista que a sessão reaproveita como continueFrom.
test("#10 — turno parcial: hook lança no meio das tools, histórico fica sem órfãos e retoma", async () => {
  const { HookRegistry, AFTER_TOOL_CALL } = await import("../../src/hooks/registry.ts");
  const hooks = new HookRegistry();
  let n = 0;
  hooks.on(AFTER_TOOL_CALL, (r: unknown) => {
    n += 1;
    if (n === 2) throw new Error("hook quebrou");
    return r;
  });
  const reg = new ToolRegistry();
  reg.add({
    name: "noop",
    description: "d",
    parameters: { type: "object", properties: {} },
    fn: () => "ok",
  });
  const llm = new FakeLLM([
    reply({
      toolCalls: [
        { id: "a", name: "noop", arguments: "{}" },
        { id: "b", name: "noop", arguments: "{}" },
        { id: "c", name: "noop", arguments: "{}" },
      ],
    }),
    reply({ content: "retomado" }),
  ]);
  const loop = new AgentLoop(
    llm,
    new EventLog(tmp(), { echo: false }),
    new Spend(),
    defaultBudget(),
    {
      hooks,
    },
  );
  await expect(loop.run(profile(), reg, "faça")).rejects.toThrow("hook quebrou");
  const hist = loop.messages;
  expect(semToolCallsOrfaos(hist)).toBe(true);
  expect(hist.find((m) => m.tool_call_id === "a")?.content).toBe("ok"); // executada fica

  // Retomada (o que AgentSession.send faz): a próxima chamada vê histórico válido.
  const r = await loop.run(profile(), reg, "", { continueFrom: hist });
  expect(r.output).toBe("retomado");
  expect(semToolCallsOrfaos(llm.seen[1]!)).toBe(true);
});

test("SPEC-0004 §4: AFTER_TOOL_CALL recebe args resolvidos e filtro assíncrono é aguardado", async () => {
  const { HookRegistry, AFTER_TOOL_CALL } = await import("../../src/hooks/registry.ts");
  const hooks = new HookRegistry();
  hooks.on(AFTER_TOOL_CALL, async (r: unknown, ctx: Record<string, unknown>) => {
    const args = ctx.args as Record<string, unknown>;
    return `${String(r)} [${String(ctx.tool)}:${String(args.path)}]`;
  });
  const reg = new ToolRegistry();
  reg.add({
    name: "write_file",
    description: "d",
    parameters: { type: "object", properties: {} },
    fn: () => "ok",
  });
  const llm = new FakeLLM([
    reply({ toolCalls: [{ id: "1", name: "write_file", arguments: '{"path":"a.ts"}' }] }),
    reply({ content: "fim" }),
  ]);
  const loop = new AgentLoop(
    llm,
    new EventLog(tmp(), { echo: false }),
    new Spend(),
    defaultBudget(),
    {
      hooks,
    },
  );
  await loop.run(profile(), reg, "faça");
  const toolMsg = llm.seen[1]!.find((m) => m.role === "tool");
  expect(String(toolMsg?.content)).toBe("ok [write_file:a.ts]");
});

// --- limite de exploração (leituras seguidas sem escrita) ---
function explorationReg(withWrite = true): ToolRegistry {
  const reg = new ToolRegistry();
  reg.add({
    name: "read_file",
    description: "d",
    parameters: { type: "object", properties: {} },
    fn: () => "conteúdo",
  });
  reg.add({
    name: "note_append",
    description: "d",
    parameters: { type: "object", properties: {} },
    fn: () => "ok",
  });
  if (withWrite) {
    reg.add({
      name: "write_file",
      description: "d",
      parameters: { type: "object", properties: {} },
      mutates: true,
      fn: () => "ok: escrito",
    });
  }
  return reg;
}
const call = (name: string, id: string) => reply({ toolCalls: [{ id, name, arguments: "{}" }] });
const reads = (n: number, prefix = "r") =>
  Array.from({ length: n }, (_, k) => call("read_file", `${prefix}${k}`));
function explorationLoop(llm: FakeLLM, nudge: number, stop: number) {
  const events: Record<string, unknown>[] = [];
  const loop = new AgentLoop(
    llm,
    new EventLog(tmp(), { echo: false, subscribers: [(e) => events.push(e)] }),
    new Spend(),
    defaultBudget(),
    {
      compaction: {
        ...DEFAULT_COMPACTION,
        explorationNudgeAfter: nudge,
        explorationStopAfter: stop,
      },
    },
  );
  return { loop, events };
}
const nudges = (msgs: Message[]) =>
  msgs.filter((m) => m.role === "user" && String(m.content).startsWith("[exploração]"));
const kinds = (events: Record<string, unknown>[], kind: string) =>
  events.filter((e) => e.kind === kind);

test("exploração: defaults nudge 12, stop 20", () => {
  expect(DEFAULT_COMPACTION.explorationNudgeAfter).toBe(12);
  expect(DEFAULT_COMPACTION.explorationStopAfter).toBe(20);
});

test("E1 — após N leituras seguidas injeta UM aviso e emite exploration_nudge", async () => {
  const llm = new FakeLLM([...reads(5), reply({ content: "fim" })]);
  const { loop, events } = explorationLoop(llm, 3, 0);
  const r = await loop.run(profile(20), explorationReg(), "faça");
  expect(r.reason).toBe("completed");
  expect(nudges(loop.messages)).toHaveLength(1);
  // o aviso entra logo após a 3ª leitura: a 4ª chamada ao LLM já o vê
  expect(nudges(llm.seen[2] ?? [])).toHaveLength(0);
  expect(nudges(llm.seen[3] ?? [])).toHaveLength(1);
  const ev = kinds(events, "exploration_nudge");
  expect(ev).toHaveLength(1);
  expect(ev[0]).toMatchObject({ agent: "t", reads: 3 });
});

test("E2 — escrita zera o contador; novo aviso só após nova sequência completa", async () => {
  const llm = new FakeLLM([
    ...reads(3, "a"),
    call("write_file", "w1"),
    ...reads(2, "b"),
    call("note_append", "n1"), // neutro: não zera nem conta
    reply({ content: "fim" }),
  ]);
  const first = explorationLoop(llm, 3, 0);
  await first.loop.run(profile(20), explorationReg(), "faça");
  expect(kinds(first.events, "exploration_nudge")).toHaveLength(1);

  const llm2 = new FakeLLM([
    ...reads(3, "a"),
    call("write_file", "w1"),
    ...reads(3, "b"),
    reply({ content: "fim" }),
  ]);
  const second = explorationLoop(llm2, 3, 0);
  await second.loop.run(profile(20), explorationReg(), "faça");
  expect(kinds(second.events, "exploration_nudge")).toHaveLength(2);
});

test("E3 — após stop leituras seguidas encerra com reason exploration_limit, sem lançar", async () => {
  const llm = new FakeLLM([...reads(10), reply({ content: "fim" })]);
  const { loop, events } = explorationLoop(llm, 2, 4);
  const r = await loop.run(profile(20), explorationReg(), "faça");
  expect(r.ok).toBe(false);
  expect(r.reason).toBe("exploration_limit");
  expect(r.iterations).toBe(4);
  expect(llm.seen).toHaveLength(4);
  expect(kinds(events, "exploration_limit")).toHaveLength(1);
  // histórico consistente: o último turno fechou com seu role:"tool"
  expect(loop.messages.at(-1)?.role).toBe("tool");
});

test("E4 — 0 desliga cada limite", async () => {
  const llm = new FakeLLM([...reads(6), reply({ content: "fim" })]);
  const { loop, events } = explorationLoop(llm, 0, 0);
  const r = await loop.run(profile(20), explorationReg(), "faça");
  expect(r.reason).toBe("completed");
  expect(events.some((e) => String(e.kind).startsWith("exploration_"))).toBe(false);
});

test("E4 — agente sem ferramenta de escrita (reviewer) nunca é afetado", async () => {
  const llm = new FakeLLM([...reads(6), reply({ content: "APROVADO" })]);
  const { loop, events } = explorationLoop(llm, 2, 3);
  const r = await loop.run(profile(20), explorationReg(false), "revise");
  expect(r.reason).toBe("completed");
  expect(nudges(loop.messages)).toHaveLength(0);
  expect(events.some((e) => String(e.kind).startsWith("exploration_"))).toBe(false);
});

// --- SPEC-0013 Q03: exploração por efeito ---
function effectReg(): ToolRegistry {
  const reg = explorationReg();
  reg.add({
    name: "run_command",
    description: "d",
    parameters: { type: "object", properties: {} },
    mutates: true,
    fn: () => "exit=0\nsaída",
  });
  reg.add({
    name: "edit_file",
    description: "d",
    parameters: { type: "object", properties: {} },
    mutates: true,
    fn: () => "ERRO: trecho não encontrado",
  });
  return reg;
}

test("Q03.1: 20 run_command de leitura seguidos disparam exploration_limit", async () => {
  const cmds = Array.from({ length: 25 }, (_, k) => call("run_command", `c${k}`));
  const llm = new FakeLLM([...cmds, reply({ content: "fim" })]);
  const { loop, events } = explorationLoop(llm, 12, 20);
  const r = await loop.run(profile(40), effectReg(), "faça");
  expect(r.reason).toBe("exploration_limit");
  expect(kinds(events, "exploration_limit")[0]).toMatchObject({ reads: 20 });
});

test("Q03.2: 12 leituras + edit_file com ERRO + 1 leitura emitem exploration_nudge", async () => {
  const llm = new FakeLLM([
    ...reads(12).slice(0, 11),
    call("edit_file", "e1"),
    ...reads(1, "z"),
    ...reads(1, "y"),
    reply({ content: "fim" }),
  ]);
  const { loop, events } = explorationLoop(llm, 13, 0);
  await loop.run(profile(40), effectReg(), "faça");
  expect(kinds(events, "exploration_nudge")).toHaveLength(1);
  expect(loop.mutated).toBe(false);
});

test("Q03.5: mutated só vira verdadeiro com efeito write", async () => {
  const onlyFailed = new FakeLLM([
    call("edit_file", "e1"),
    call("run_command", "c1"),
    reply({ content: "fim" }),
  ]);
  const a = explorationLoop(onlyFailed, 0, 0);
  await a.loop.run(profile(10), effectReg(), "faça");
  expect(a.loop.mutated).toBe(false);

  const reg = effectReg();
  reg.add({
    name: "custom",
    description: "d",
    parameters: { type: "object", properties: {} },
    fn: () => "qualquer",
    effect: () => "write",
  });
  const b = explorationLoop(new FakeLLM([call("custom", "x1"), reply({ content: "fim" })]), 0, 0);
  await b.loop.run(profile(10), reg, "faça");
  expect(b.loop.mutated).toBe(true);
});

// --- SPEC-0013 Q09: payload só por opt-in ---
function payloadRun(script: LLMReply[]) {
  const dir = tmp();
  const events: Record<string, unknown>[] = [];
  const loop = new AgentLoop(
    new FakeLLM(script),
    new EventLog(dir, { echo: false, subscribers: [(e) => events.push(e)] }),
    new Spend(),
    defaultBudget(),
  );
  return { loop, events, dir };
}

test("Q09.1: por padrão llm_call/llm_error não têm input nem output", async () => {
  const prev = process.env.HX_LOG_PAYLOADS;
  Reflect.deleteProperty(process.env, "HX_LOG_PAYLOADS");
  try {
    const { loop, events } = payloadRun([reply({ content: "pronto" })]);
    await loop.run(profile(), new ToolRegistry(), "faça");
    const ev = kinds(events, "llm_call")[0]!;
    expect(ev).not.toHaveProperty("input");
    expect(ev).not.toHaveProperty("output");
    expect(ev).toMatchObject({ inputMessages: 2, outputChars: 6 });
    expect(String(ev.inputSha256)).toMatch(/^[0-9a-f]{64}$/);
    expect(typeof ev.inputChars).toBe("number");

    const seen: Record<string, unknown>[] = [];
    const failing = new AgentLoop(
      {
        async complete() {
          throw new LLMError("x");
        },
      },
      new EventLog(tmp(), { echo: false, subscribers: [(e) => seen.push(e)] }),
      new Spend(),
      defaultBudget(),
    );
    await expect(failing.run(profile(), new ToolRegistry(), "faça")).rejects.toThrow();
    const err = seen.find((e) => e.kind === "llm_error")!;
    expect(err).not.toHaveProperty("input");
    expect(err).toHaveProperty("inputSha256");
  } finally {
    if (prev === undefined) Reflect.deleteProperty(process.env, "HX_LOG_PAYLOADS");
    else process.env.HX_LOG_PAYLOADS = prev;
  }
});

test("Q09.3: HX_LOG_PAYLOADS=1 grava payload", async () => {
  const prev = process.env.HX_LOG_PAYLOADS;
  process.env.HX_LOG_PAYLOADS = "1";
  try {
    const { loop, events } = payloadRun([reply({ content: "pronto" })]);
    await loop.run(profile(), new ToolRegistry(), "faça");
    const ev = kinds(events, "llm_call")[0]!;
    expect(ev.output).toBe("pronto");
    expect(ev.input).toEqual([
      { role: "system", content: "s" },
      { role: "user", content: "faça" },
    ]);
  } finally {
    if (prev === undefined) Reflect.deleteProperty(process.env, "HX_LOG_PAYLOADS");
    else process.env.HX_LOG_PAYLOADS = prev;
  }
});

test("Q09.7: events.jsonl cresce linearmente com histórico crescente", async () => {
  const prev = process.env.HX_LOG_PAYLOADS;
  Reflect.deleteProperty(process.env, "HX_LOG_PAYLOADS");
  try {
    const big = "x".repeat(2000);
    const reg = new ToolRegistry();
    reg.add({
      name: "read_file",
      description: "d",
      parameters: { type: "object", properties: {} },
      fn: () => big,
    });
    const script = [...reads(49), reply({ content: "fim" })];
    const { loop, events, dir } = payloadRun(script);
    await loop.run(profile(60), reg, "faça");
    const calls = kinds(events, "llm_call");
    expect(calls).toHaveLength(50);
    const sum = calls.reduce((n, e) => n + JSON.stringify(e).length, 0);
    const llmLines = readFileSync(join(dir, "events.jsonl"), "utf8")
      .split("\n")
      .filter((l) => l.includes('"llm_call"'));
    const size = llmLines.reduce((n, l) => n + l.length, 0);
    expect(size).toBeLessThan(2 * sum);
    // sem payload, cada evento é pequeno mesmo com histórico de ~100 KB
    expect(Math.max(...llmLines.map((l) => l.length))).toBeLessThan(2000);
  } finally {
    if (prev === undefined) Reflect.deleteProperty(process.env, "HX_LOG_PAYLOADS");
    else process.env.HX_LOG_PAYLOADS = prev;
  }
});
