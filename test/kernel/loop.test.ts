import { expect, test } from "bun:test";
// paridade: reference/tests/test_loop_steering.py (parcial), test_loop_budget.py
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Spend, defaultBudget } from "../../src/kernel/budget.ts";
import { type CompactionConfig, DEFAULT_COMPACTION } from "../../src/kernel/compaction.ts";
import { EventLog } from "../../src/kernel/events.ts";
import { LLMError, type LLMReply, type Message } from "../../src/kernel/llm.ts";
import {
  type AgentLike,
  AgentLoop,
  MAX_STALLED_NUDGES,
  blockedResult,
  eagerSkillsIn,
} from "../../src/kernel/loop.ts";
import { setLogPayloads } from "../../src/kernel/redact.ts";
import type { ToolContext } from "../../src/tools/registry.ts";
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
  expect(String(toolMsg?.content)).toMatch(/^ERROR: running 'boom' failed/);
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

test("llm_start: emitido uma vez antes de cada chamada ao modelo, com agente, iteração e modelo pedido", async () => {
  const seen: Record<string, unknown>[] = [];
  const reg = new ToolRegistry();
  reg.add({
    name: "noop",
    description: "d",
    parameters: { type: "object", properties: {} },
    fn: () => "ok",
  });
  const llm = new FakeLLM([
    reply({ toolCalls: [{ id: "c1", name: "noop", arguments: "{}" }], model: "servido-z" }),
    reply({ content: "fim" }),
  ]);
  const loop = new AgentLoop(
    llm,
    new EventLog(tmp(), { echo: false, subscribers: [(event) => seen.push(event)] }),
    new Spend(),
    defaultBudget(),
  );
  await loop.run({ ...profile(), model: "pedido-y" }, reg, "faça");
  const starts = seen.filter((e) => e.kind === "llm_start");
  expect(starts.map((e) => ({ agent: e.agent, iteration: e.iteration, model: e.model }))).toEqual([
    { agent: "t", iteration: 1, model: "pedido-y" },
    { agent: "t", iteration: 2, model: "pedido-y" },
  ]);
  // Cada llm_start precede o llm_call da mesma iteração.
  const ordem = seen
    .filter((e) => e.kind === "llm_start" || e.kind === "llm_call")
    .map((e) => `${e.kind}:${e.iteration}`);
  expect(ordem).toEqual(["llm_start:1", "llm_call:1", "llm_start:2", "llm_call:2"]);
});

test("llm_start: emitido também quando a chamada falha (precede o llm_error)", async () => {
  const seen: Record<string, unknown>[] = [];
  const llm = {
    async complete(): Promise<LLMReply> {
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
  expect(
    seen.filter((e) => e.kind === "llm_start" || e.kind === "llm_error").map((e) => e.kind),
  ).toEqual(["llm_start", "llm_error"]);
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

test("Q54.1: llm_call traz duração, modelo pedido × servido e tokens de cache", async () => {
  const seen: Record<string, unknown>[] = [];
  const llm = new FakeLLM([
    reply({
      content: "ok",
      model: "servido",
      requestedModel: "pedido",
      durationMs: 1234,
      usage: {
        inputTokens: 100,
        outputTokens: 5,
        costUsd: 0.01,
        cachedInputTokens: 80,
        cacheCreationInputTokens: 15,
      },
    }),
  ]);
  const loop = new AgentLoop(
    llm,
    new EventLog(tmp(), { echo: false, subscribers: [(event) => seen.push(event)] }),
    new Spend(),
    defaultBudget(),
  );
  await loop.run({ ...profile(), model: "pedido" }, new ToolRegistry(), "faça");
  const call = seen.find((e) => e.kind === "llm_call");
  expect(call).toMatchObject({
    model: "servido",
    requestedModel: "pedido",
    durationMs: 1234,
    inTokens: 100,
    outTokens: 5,
    usd: 0.01,
    cachedTokens: 80,
    cacheCreationTokens: 15,
  });
});

test("ADR-0042: llm_call traz o esforço enviado e o finish_reason; sem esforço, null (padrão do provedor)", async () => {
  const seen: Record<string, unknown>[] = [];
  const llm = new FakeLLM([reply({ content: "ok", effort: "high", finishReason: "stop" })]);
  const loop = new AgentLoop(
    llm,
    new EventLog(tmp(), { echo: false, subscribers: [(event) => seen.push(event)] }),
    new Spend(),
    defaultBudget(),
  );
  await loop.run(profile(), new ToolRegistry(), "faça");
  expect(seen.find((e) => e.kind === "llm_call")?.effort).toBe("high");
  expect(seen.find((e) => e.kind === "llm_call")?.finishReason).toBe("stop");

  const seen2: Record<string, unknown>[] = [];
  const loop2 = new AgentLoop(
    new FakeLLM([reply({ content: "ok" })]),
    new EventLog(tmp(), { echo: false, subscribers: [(event) => seen2.push(event)] }),
    new Spend(),
    defaultBudget(),
  );
  await loop2.run(profile(), new ToolRegistry(), "faça");
  const call = seen2.find((e) => e.kind === "llm_call") ?? {};
  expect("effort" in call).toBe(true);
  expect(call.effort).toBeNull();
});

test("Q54.1: sem cache reportado, llm_call não inventa campos de cache", async () => {
  const seen: Record<string, unknown>[] = [];
  const llm = new FakeLLM([reply({ content: "ok" })]);
  const loop = new AgentLoop(
    llm,
    new EventLog(tmp(), { echo: false, subscribers: [(event) => seen.push(event)] }),
    new Spend(),
    defaultBudget(),
  );
  await loop.run(profile(), new ToolRegistry(), "faça");
  const call = seen.find((e) => e.kind === "llm_call") ?? {};
  expect("cachedTokens" in call).toBe(false);
  expect("cacheCreationTokens" in call).toBe(false);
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
  expect(String(blocked?.content)).toBe("BLOCKED: hook: vetado"); // sem [FILTERED]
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
  expect(r.output).toBe("interrupted by the user");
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
  expect(content).toContain("[truncated: original result had ");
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
      writesFiles: true,
      fn: () => "ok: escrito",
    });
  }
  return reg;
}
const call = (name: string, id: string) =>
  reply({ toolCalls: [{ id, name, arguments: JSON.stringify({ k: id }) }] });
const reads = (n: number, prefix = "r") =>
  Array.from({ length: n }, (_, k) => call("read_file", `${prefix}${k}`));
// Os testes legados abaixo cobrem o modo `user_message` (o comportamento anterior, E2); o modo
// `tool_result` (o padrão) tem os seus próprios logo depois.
function explorationLoop(
  llm: FakeLLM,
  nudge: number,
  stop: number,
  mode: CompactionConfig["explorationNudge"] = "user_message",
) {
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
        explorationNudge: mode,
      },
    },
  );
  return { loop, events };
}
const nudges = (msgs: Message[]) =>
  msgs.filter((m) => m.role === "user" && String(m.content).startsWith("[exploration]"));
const kinds = (events: Record<string, unknown>[], kind: string) =>
  events.filter((e) => e.kind === kind);

test("exploração: defaults nudge 8 (Q57.4), stop 20", () => {
  expect(DEFAULT_COMPACTION.explorationNudgeAfter).toBe(8);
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
  const text = String(nudges(loop.messages)[0]?.content);
  expect(text).toContain("write_file/edit_file");
  expect(text).toContain('"already satisfied"');
});

test("C5a — o aviso de exploração anuncia o corte exploration_limit no limiar configurado", async () => {
  const llm = new FakeLLM([...reads(4), reply({ content: "fim" })]);
  const { loop } = explorationLoop(llm, 3, 7);
  await loop.run(profile(20), explorationReg(), "faça");
  expect(String(nudges(loop.messages)[0]?.content)).toContain("exploration_limit at 7 reads");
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

// --- modo `tool_result` (padrão): o aviso vai no fim do resultado da leitura que cruza o limiar ---
const toolMsgs = (msgs: Message[]) => msgs.filter((m) => m.role === "tool");

test("exploração: o modo padrão é tool_result", () => {
  expect(DEFAULT_COMPACTION.explorationNudge).toBe("tool_result");
});

test("tool_result E1 — a leitura que cruza o limiar leva a linha no fim; nenhuma mensagem user extra", async () => {
  const llm = new FakeLLM([...reads(5), reply({ content: "fim" })]);
  const { loop, events } = explorationLoop(llm, 3, 20, "tool_result");
  const r = await loop.run(profile(20), explorationReg(), "faça");
  expect(r.reason).toBe("completed");
  expect(nudges(loop.messages)).toHaveLength(0);
  expect(loop.messages.filter((m) => m.role === "user")).toHaveLength(1); // só a tarefa
  const results = toolMsgs(loop.messages).map((m) => String(m.content));
  expect(results.slice(0, 2)).toEqual(["conteúdo", "conteúdo"]);
  expect(results[2]).toBe(
    'conteúdo\n\n[exploration] 3 reads without a write — make the edit now with write_file/edit_file, or answer "already satisfied" with file:line evidence; at 20 the run stops.',
  );
  // uma vez por sequência, como no modo user_message
  expect(results.slice(3)).toEqual(["conteúdo", "conteúdo"]);
  const ev = kinds(events, "exploration_nudge");
  expect(ev).toHaveLength(1);
  expect(ev[0]).toMatchObject({ agent: "t", mode: "tool_result", reads: 3, threshold: 3 });
});

test("tool_result — o aviso só acrescenta no fim: o prefixo já enviado fica idêntico byte a byte", async () => {
  const llm = new FakeLLM([...reads(4), reply({ content: "fim" })]);
  const { loop } = explorationLoop(llm, 3, 0, "tool_result");
  await loop.run(profile(20), explorationReg(), "faça");
  // a cada chamada, o histórico anterior é prefixo exato do seguinte (cache de prompt intacto)
  for (let k = 1; k < llm.seen.length; k++) {
    const prev = llm.seen[k - 1] ?? [];
    const next = llm.seen[k] ?? [];
    expect(JSON.stringify(next.slice(0, prev.length))).toBe(JSON.stringify(prev));
  }
  // a chamada logo após a 3ª leitura já vê o aviso, como última coisa do histórico
  const after = llm.seen[3] ?? [];
  expect(after.at(-1)?.role).toBe("tool");
  expect(String(after.at(-1)?.content)).toMatch(
    /^conteúdo\n\n\[exploration\] 3 reads without a write — .*keep reading and the run may end\.$/,
  );
  expect(nudges(after)).toHaveLength(0);
});

test("tool_result — várias leituras no mesmo turno: a linha vai só no resultado da que cruza", async () => {
  const batch = reply({
    toolCalls: [0, 1, 2, 3].map((k) => ({
      id: `b${k}`,
      name: "read_file",
      arguments: JSON.stringify({ k }),
    })),
  });
  const llm = new FakeLLM([batch, reply({ content: "fim" })]);
  const { loop } = explorationLoop(llm, 2, 0, "tool_result");
  await loop.run(profile(20), explorationReg(), "faça");
  const results = toolMsgs(loop.messages).map((m) => String(m.content));
  expect(results.map((r) => r.includes("[exploration]"))).toEqual([false, true, false, false]);
  expect(results[1]).toContain("[exploration] 2 reads without a write");
});

test("tool_result — fase confinada (PLAN): a linha pede o arquivo de plano", async () => {
  const reg = explorationReg(false);
  reg.add({
    name: "write_file",
    description: "d",
    parameters: { type: "object", properties: {} },
    mutates: true,
    writesFiles: true,
    writeScope: [".ai/runs/x/PLAN.md"],
    fn: () => "ok: escrito",
  });
  const llm = new FakeLLM([...reads(2), reply({ content: "fim" })]);
  const { loop } = explorationLoop(llm, 2, 0, "tool_result");
  await loop.run(profile(20), reg, "planeje");
  const last = String(toolMsgs(loop.messages)[1]?.content);
  expect(last).toContain("write the plan file (.ai/runs/x/PLAN.md)");
  expect(last).not.toContain("make the edit");
});

test("tool_result — agente sem ferramenta de escrita nunca recebe a linha", async () => {
  const llm = new FakeLLM([...reads(4), reply({ content: "APROVADO" })]);
  const { loop, events } = explorationLoop(llm, 2, 0, "tool_result");
  await loop.run(profile(20), explorationReg(false), "revise");
  const marked = toolMsgs(loop.messages).filter((m) => String(m.content).includes("[exploration]"));
  expect(marked).toHaveLength(0);
  expect(events.some((e) => String(e.kind).startsWith("exploration_"))).toBe(false);
});

test("E3 nos dois modos — exploration_limit encerra no mesmo número de leituras", async () => {
  for (const mode of ["tool_result", "user_message"] as const) {
    const llm = new FakeLLM([...reads(10), reply({ content: "fim" })]);
    const { loop, events } = explorationLoop(llm, 2, 4, mode);
    const r = await loop.run(profile(20), explorationReg(), "faça");
    expect(r.reason).toBe("exploration_limit");
    expect(r.iterations).toBe(4);
    expect(llm.seen).toHaveLength(4);
    expect(kinds(events, "exploration_limit")[0]).toMatchObject({ reads: 4 });
    expect(kinds(events, "exploration_nudge")).toHaveLength(1);
    expect(kinds(events, "exploration_nudge_resolved")).toHaveLength(0);
  }
});

test("exploration_nudge_resolved mede as leituras vistas depois do aviso, nos dois modos", async () => {
  for (const mode of ["tool_result", "user_message"] as const) {
    const llm = new FakeLLM([
      ...reads(5, "a"), // aviso com a 3ª; o modelo ainda lê mais 2
      call("write_file", "w1"),
      ...reads(3, "b"), // nova sequência: novo aviso, sem escrita depois
      reply({ content: "fim" }),
    ]);
    const { loop, events } = explorationLoop(llm, 3, 0, mode);
    await loop.run(profile(20), explorationReg(), "faça");
    const ev = kinds(events, "exploration_nudge");
    expect(ev).toHaveLength(2);
    expect(ev.every((e) => e.mode === mode && e.threshold === 3)).toBe(true);
    const resolved = kinds(events, "exploration_nudge_resolved");
    expect(resolved).toHaveLength(1);
    expect(resolved[0]).toMatchObject({ agent: "t", mode, readsAfterNudge: 2 });
  }
});

test("tool_result — escrita no mesmo turno do aviso fecha com readsAfterNudge 0", async () => {
  const turn = reply({
    toolCalls: [
      { id: "r0", name: "read_file", arguments: '{"k":0}' },
      { id: "r1", name: "read_file", arguments: '{"k":1}' },
      { id: "r2", name: "read_file", arguments: '{"k":2}' },
      { id: "w0", name: "write_file", arguments: "{}" },
    ],
  });
  const llm = new FakeLLM([turn, reply({ content: "fim" })]);
  const { loop, events } = explorationLoop(llm, 2, 0, "tool_result");
  await loop.run(profile(20), explorationReg(), "faça");
  expect(kinds(events, "exploration_nudge")).toHaveLength(1);
  expect(kinds(events, "exploration_nudge_resolved")[0]).toMatchObject({ readsAfterNudge: 0 });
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
    writesFiles: true,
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

test("Q09.1: com payload desligado llm_call/llm_error não têm input nem output", async () => {
  const prev = process.env.HX_LOG_PAYLOADS;
  Reflect.deleteProperty(process.env, "HX_LOG_PAYLOADS");
  // O Orchestrator liga o payload por padrão (config); aqui o loop roda sem ele, de propósito.
  setLogPayloads(false);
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

test("LP.3: [observability] log_payloads (sem a variável de ambiente) grava payload", async () => {
  const prev = process.env.HX_LOG_PAYLOADS;
  Reflect.deleteProperty(process.env, "HX_LOG_PAYLOADS");
  setLogPayloads(true);
  try {
    const { loop, events } = payloadRun([reply({ content: "pronto" })]);
    await loop.run(profile(), new ToolRegistry(), "faça");
    expect(kinds(events, "llm_call")[0]?.output).toBe("pronto");
  } finally {
    setLogPayloads(false);
    if (prev !== undefined) process.env.HX_LOG_PAYLOADS = prev;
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

// --- SPEC-0013 Onda 3 (W3-T1) ---
function eventsLoop(llm: AgentLike, opts: ConstructorParameters<typeof AgentLoop>[4] = {}) {
  const events: Record<string, unknown>[] = [];
  const loop = new AgentLoop(
    llm,
    new EventLog(tmp(), { echo: false, subscribers: [(e) => events.push(e)] }),
    new Spend(),
    defaultBudget(),
    opts,
  );
  return { loop, events };
}
const same = (name: string, id: string, args = '{"cmd":"make"}') =>
  reply({ toolCalls: [{ id, name, arguments: args }] });
function countingReg(): { reg: ToolRegistry; ran: string[] } {
  const ran: string[] = [];
  const reg = new ToolRegistry();
  for (const name of ["run_command", "write_file"]) {
    reg.add({
      name,
      description: "d",
      parameters: { type: "object", properties: {} },
      mutates: name === "write_file",
      fn: (a) => {
        ran.push(name);
        return name === "write_file" ? `ok: ${JSON.stringify(a)}` : "ERRO: falhou";
      },
    });
  }
  return { reg, ran };
}

test("Q16.1: 3 repetições → aviso; 5ª → repetition_limit (no loop)", async () => {
  const llm = new FakeLLM(Array.from({ length: 8 }, (_, k) => same("run_command", `c${k}`)));
  const { loop, events } = eventsLoop(llm);
  const { reg, ran } = countingReg();
  const r = await loop.run(profile(20), reg, "faça");
  expect(r.reason).toBe("repetition_limit");
  expect(r.ok).toBe(false);
  expect(r.iterations).toBe(5);
  expect(kinds(events, "repetition_warning")).toHaveLength(1);
  expect(kinds(events, "repetition_warning")[0]).toMatchObject({ tool: "run_command", count: 3 });
  // a 5ª não executa; o turno fica fechado (sem tool_call órfão)
  expect(ran).toHaveLength(4);
  const warn = loop.messages.filter(
    (m) => m.role === "user" && String(m.content).startsWith("[repetition]"),
  );
  expect(warn).toHaveLength(1);
  expect(String(warn[0]?.content)).toContain("repetition_limit at 5 identical calls");
  const last = loop.messages.at(-1);
  expect(last?.role).toBe("tool");
});

test("Q16.1: limiar por perfil (0 desliga)", async () => {
  const llm = new FakeLLM([
    ...Array.from({ length: 6 }, (_, k) => same("run_command", `c${k}`)),
    reply({ content: "fim" }),
  ]);
  const { loop, events } = eventsLoop(llm);
  const r = await loop.run(
    { ...profile(20), repetition: { warnAfter: 0, stopAfter: 0 } },
    countingReg().reg,
    "faça",
  );
  expect(r.reason).toBe("completed");
  expect(kinds(events, "repetition_warning")).toHaveLength(0);
});

test("Q16.2: corte aparece como evento repetition_limit (e reason para o report)", async () => {
  const llm = new FakeLLM(Array.from({ length: 6 }, (_, k) => same("run_command", `c${k}`)));
  const { loop, events } = eventsLoop(llm);
  const r = await loop.run(profile(20), countingReg().reg, "faça");
  expect(kinds(events, "repetition_limit")[0]).toMatchObject({
    agent: "t",
    tool: "run_command",
    count: 5,
  });
  expect(r.reason).toBe("repetition_limit");
});

test("Q19.2: com gates, JSON inválido devolve o ERRO padrão e o gate não é chamado", async () => {
  const { HookRegistry, BEFORE_TOOL_CALL } = await import("../../src/hooks/registry.ts");
  const hooks = new HookRegistry();
  let gateCalls = 0;
  hooks.on(BEFORE_TOOL_CALL, () => {
    gateCalls += 1;
    return null;
  });
  const { reg, ran } = countingReg();
  const llm = new FakeLLM([
    reply({ toolCalls: [{ id: "1", name: "write_file", arguments: '{"path": "a"' }] }),
    reply({ content: "fim" }),
  ]);
  const { loop } = eventsLoop(llm, { hooks });
  await loop.run(profile(), reg, "faça");
  expect(gateCalls).toBe(0);
  expect(ran).toHaveLength(0);
  const toolMsg = llm.seen[1]!.find((m) => m.role === "tool");
  expect(String(toolMsg?.content)).toMatch(/^ERROR: arguments are not valid JSON/);
  // mesmo texto que o caminho sem gates
  const ungated = await reg.call("write_file", '{"path": "a"');
  expect(String(toolMsg?.content)).toBe(ungated);
});

test("Q17.2: finishReason=length não executa tools, emite tool_call_truncated e o FS não muda", async () => {
  const dir = tmp();
  const reg = new ToolRegistry();
  reg.add({
    name: "write_file",
    description: "d",
    parameters: { type: "object", properties: {} },
    mutates: true,
    fn: (a) => {
      writeFileSync(join(dir, "f.txt"), String(a.content));
      return "ok";
    },
  });
  const truncated = {
    ...reply({
      toolCalls: [{ id: "1", name: "write_file", arguments: '{"path":"f.txt","content":"x' }],
    }),
    finishReason: "length",
  };
  const llm = new FakeLLM([truncated, reply({ content: "fim" })]);
  const { loop, events } = eventsLoop(llm);
  const r = await loop.run(profile(), reg, "faça");
  expect(r.reason).toBe("completed");
  expect(existsSync(join(dir, "f.txt"))).toBe(false);
  expect(kinds(events, "tool_call_truncated")[0]).toMatchObject({
    agent: "t",
    tools: ["write_file"],
  });
  const toolMsg = llm.seen[1]!.find((m) => m.role === "tool");
  expect(String(toolMsg?.content)).toMatch(/^ERROR: your reply was cut off/);
  expect(loop.mutated).toBe(false);
});

test("Q17.2: K truncamentos seguidos encerram com reason truncated", async () => {
  const cut = () => ({
    ...reply({ toolCalls: [{ id: "1", name: "write_file", arguments: '{"a' }] }),
    finishReason: "length",
  });
  const llm = new FakeLLM([cut(), cut(), cut(), cut(), reply({ content: "nunca" })]);
  const { loop, events } = eventsLoop(llm);
  const r = await loop.run(profile(10), countingReg().reg, "faça");
  expect(r.reason).toBe("truncated");
  expect(kinds(events, "tool_call_truncated")).toHaveLength(3);
});

test("Q17.3: require_completion não encerra sem complete_task (evento completion_nudge)", async () => {
  const schemasSeen: unknown[] = [];
  const script = [
    reply({ content: "acho que terminei" }),
    reply({
      toolCalls: [{ id: "c", name: "complete_task", arguments: '{"summary":"feito X"}' }],
    }),
  ];
  const llm = {
    async complete(_m: Message[], tools?: unknown) {
      schemasSeen.push(tools);
      return script.shift()!;
    },
  };
  const { loop, events } = eventsLoop(llm);
  const r = await loop.run({ ...profile(), requireCompletion: true }, new ToolRegistry(), "faça");
  expect(kinds(events, "completion_nudge")).toHaveLength(1);
  expect(
    loop.messages.some((m) => m.role === "user" && String(m.content).startsWith("[completion] ")),
  ).toBe(true);
  expect(r).toMatchObject({ ok: true, output: "feito X", reason: "completed", iterations: 2 });
  expect(JSON.stringify(schemasSeen[0])).toContain("complete_task");
});

test("Q17.3: sem require_completion, texto sem tool encerra (comportamento antigo)", async () => {
  const { loop, events } = eventsLoop(new FakeLLM([reply({ content: "ok" })]));
  const r = await loop.run(profile(), new ToolRegistry(), "faça");
  expect(r.reason).toBe("completed");
  expect(kinds(events, "completion_nudge")).toHaveLength(0);
});

test("Q18.1: turnos ≥ 50% recebem o bloco <budget>", async () => {
  const llm = new FakeLLM([...reads(3), reply({ content: "fim" })]);
  const { loop } = eventsLoop(llm);
  await loop.run(profile(4), explorationReg(), "faça");
  const budgetIn = (msgs: Message[]) =>
    msgs.filter(
      (m) => m.role === "user" && /^<budget>\d+\/\d+ iterations<\/budget>$/.test(String(m.content)),
    );
  expect(budgetIn(llm.seen[0]!)).toHaveLength(0); // 1/4
  expect(String(llm.seen[1]!.at(-1)?.content)).toBe("<budget>2/4 iterations</budget>");
  expect(String(llm.seen[3]!.at(-1)?.content)).toBe("<budget>4/4 iterations</budget>");
  expect(budgetIn(llm.seen[3]!)).toHaveLength(3);
});

test("Q12.2: com <budget> (Q18), mensagens da iteração i são prefixo das de i+1", async () => {
  const llm = new FakeLLM([...reads(5), reply({ content: "fim" })]);
  const { loop } = eventsLoop(llm);
  await loop.run(profile(6), explorationReg(), "faça");
  for (let k = 0; k + 1 < llm.seen.length; k++) {
    const a = llm.seen[k]!.map((m) => JSON.stringify(m));
    const b = llm.seen[k + 1]!.map((m) => JSON.stringify(m));
    expect(b.slice(0, a.length)).toEqual(a);
  }
});

// Duplo do ToolRegistry de W3-T4: recebe o contexto {signal, deadline}.
class CtxRegistry extends ToolRegistry {
  ctxs: (ToolContext | undefined)[] = [];
  constructor(private impl: (ctx: ToolContext | undefined) => Promise<string>) {
    super();
  }
  override async call(
    _name: string,
    _args: string | Record<string, unknown>,
    ctx?: ToolContext,
  ): Promise<string> {
    this.ctxs.push(ctx);
    return this.impl(ctx);
  }
}

test("Q20.1: cancelar durante a tool aborta via sinal e emite tool_aborted", async () => {
  const ac = new AbortController();
  const reg = new CtxRegistry(
    (ctx) =>
      new Promise((resolve) => {
        const t = setTimeout(() => resolve("exit=0"), 60_000);
        ctx?.signal?.addEventListener("abort", () => {
          clearTimeout(t);
          resolve("ERRO: abortado");
        });
        // cancela a partir do INÍCIO da tool (não de um relógio global): sob carga um
        // abort agendado antes do loop chegar à tool o cortava antes de qualquer tool_aborted
        setTimeout(() => ac.abort(), 10);
      }),
  );
  const llm = new FakeLLM([
    reply({
      toolCalls: [
        { id: "1", name: "run_command", arguments: '{"cmd":"sleep 60"}' },
        { id: "2", name: "run_command", arguments: '{"cmd":"echo"}' },
      ],
    }),
    reply({ content: "nunca" }),
  ]);
  const { loop, events } = eventsLoop(llm, { cancel: ac.signal });
  const t0 = Date.now();
  const r = await loop.run(profile(), reg, "faça");
  expect(Date.now() - t0).toBeLessThan(2000);
  expect(r.reason).toBe("interrupted");
  expect(kinds(events, "tool_aborted")[0]).toMatchObject({ agent: "t", tool: "run_command" });
  expect(reg.ctxs[0]?.signal).toBe(ac.signal);
  expect(reg.ctxs).toHaveLength(1); // a 2ª não roda
  expect(loop.messages.filter((m) => m.role === "tool")).toHaveLength(2); // sem órfão
});

test("Q20.2 (parte do loop): deadline estourado durante a tool encerra com time_limit", async () => {
  const deadline = Date.now() + 30;
  const reg = new CtxRegistry(async () => {
    await Bun.sleep(80);
    return "exit=0";
  });
  const llm = new FakeLLM([
    reply({ toolCalls: [{ id: "1", name: "run_command", arguments: "{}" }] }),
    reply({ content: "nunca" }),
  ]);
  const { loop, events } = eventsLoop(llm, { deadline });
  const r = await loop.run(profile(), reg, "faça");
  expect(r.reason).toBe("time_limit");
  expect(r.ok).toBe(false);
  expect(reg.ctxs[0]?.deadline).toBe(deadline);
  expect(kinds(events, "time_limit")).toHaveLength(1);
});

test("Q20.3 (parte do loop): deadline vem de max_wall_seconds quando não é dado", async () => {
  const reg = new CtxRegistry(async () => "ok");
  const llm = new FakeLLM([
    reply({ toolCalls: [{ id: "1", name: "run_command", arguments: "{}" }] }),
    reply({ content: "fim" }),
  ]);
  const loop = new AgentLoop(llm, new EventLog(tmp(), { echo: false }), new Spend(), {
    ...defaultBudget(),
    maxWallSeconds: 100,
  });
  const before = Date.now();
  await loop.run(profile(), reg, "faça");
  const d = reg.ctxs[0]?.deadline ?? 0;
  expect(d).toBeGreaterThan(before + 90_000);
  expect(d).toBeLessThanOrEqual(Date.now() + 100_000);
});

test("C7 — motivo de hook que já começa com BLOCKED: vai verbatim (sem prefixo dobrado)", () => {
  expect(blockedResult("BLOCKED: run_command 'x': nope")).toBe("BLOCKED: run_command 'x': nope");
  expect(blockedResult("vetado")).toBe("BLOCKED: hook: vetado");
  expect(blockedResult("")).toBe("BLOCKED: hook: no reason given");
});

// Q59 (caso 03 do eval observatorio): o revisor gastou as 12 iterações lendo e saiu sem veredito
// (`completed_unreviewed`). Com `finalVerdict`, o limite abre um último turno sem ferramentas que
// pede o veredito do que já foi lido.
test("Q61: perfil com finalVerdict faz um turno final sem ferramentas no limite de iterações", async () => {
  const reg = new ToolRegistry();
  reg.add({
    name: "ler",
    description: "d",
    parameters: { type: "object", properties: {} },
    fn: () => "conteúdo",
  });
  const calls: { tools: unknown; last: string }[] = [];
  let n = 0;
  const llm = {
    async complete(messages: Message[], tools: unknown) {
      calls.push({ tools, last: String(messages.at(-1)?.content ?? "") });
      n += 1;
      return n <= 2
        ? reply({ toolCalls: [{ id: String(n), name: "ler", arguments: "{}" }] })
        : reply({ content: "REJECTED: falta teste" });
    },
  };
  const kinds: string[] = [];
  const loop = new AgentLoop(
    llm,
    new EventLog(tmp(), { echo: false, subscribers: [(e) => kinds.push(String(e.kind))] }),
    new Spend(),
    defaultBudget(),
  );
  const r = await loop.run({ ...profile(2), finalVerdict: true }, reg, "revise");
  expect(r.ok).toBe(true);
  expect(r.reason).toBe("final_verdict");
  expect(r.output).toBe("REJECTED: falta teste");
  expect(calls).toHaveLength(3);
  expect(calls[2]?.tools).toBeNull();
  expect(calls[2]?.last).toMatch(/verdict/i);
  expect(kinds).toContain("agent_final_verdict");

  n = 0;
  calls.length = 0;
  const semFinal = await loop.run(profile(2), reg, "revise");
  expect(semFinal.reason).toBe("max_iterations");
  expect(calls).toHaveLength(2);
});

// --- Limite de exploração só para quem escreve arquivo; turno final generalizado ---
function shellOnlyReg(): ToolRegistry {
  const reg = explorationReg(false);
  reg.add({
    name: "run_command",
    description: "d",
    parameters: { type: "object", properties: {} },
    mutates: true,
    fn: () => "exit=0\nsaída",
  });
  return reg;
}

test("C1: agente com run_command mas sem write_file/edit_file não recebe aviso nem corte", async () => {
  const llm = new FakeLLM([
    ...reads(4),
    ...Array.from({ length: 4 }, (_, k) => call("run_command", `c${k}`)),
    reply({ content: "relatório" }),
  ]);
  const { loop, events } = explorationLoop(llm, 2, 3);
  const r = await loop.run(profile(20), shellOnlyReg(), "teste");
  expect(r.reason).toBe("completed");
  expect(nudges(loop.messages)).toHaveLength(0);
  expect(events.some((e) => String(e.kind).startsWith("exploration_"))).toBe(false);
});

test("fase confinada (PLAN): o aviso pede o arquivo de plano, não a edição", async () => {
  const reg = explorationReg(false);
  reg.add({
    name: "write_file",
    description: "d",
    parameters: { type: "object", properties: {} },
    mutates: true,
    writesFiles: true,
    writeScope: [".ai/runs/x/PLAN.md"],
    fn: () => "ok: escrito",
  });
  const llm = new FakeLLM([...reads(3), reply({ content: "fim" })]);
  const { loop } = explorationLoop(llm, 2, 0);
  await loop.run(profile(20), reg, "planeje");
  const text = String(nudges(loop.messages)[0]?.content);
  expect(text).toContain("write the plan file");
  expect(text).toContain(".ai/runs/x/PLAN.md");
  expect(text).not.toContain("make the edit");
});

/** LLM que pede `read_file` enquanto há ferramentas e responde `final` no turno sem elas. */
function readingLLM(final: string) {
  const calls: { tools: unknown; last: string }[] = [];
  let n = 0;
  return {
    calls,
    async complete(messages: Message[], tools: unknown) {
      calls.push({ tools, last: String(messages.at(-1)?.content ?? "") });
      n += 1;
      return tools === null
        ? reply({ content: final })
        : reply({
            toolCalls: [{ id: `r${n}`, name: "read_file", arguments: JSON.stringify({ n }) }],
          });
    },
  };
}
function limitLoop(llm: AgentLike, stop = 0) {
  const events: string[] = [];
  const loop = new AgentLoop(
    llm,
    new EventLog(tmp(), { echo: false, subscribers: [(e) => events.push(String(e.kind))] }),
    new Spend(),
    defaultBudget(),
    {
      compaction: { ...DEFAULT_COMPACTION, explorationNudgeAfter: 0, explorationStopAfter: stop },
    },
  );
  return { loop, events };
}

test("C2: finalVerdict também vale no limite de exploração (turno sem ferramentas)", async () => {
  const llm = readingLLM("REJECTED\nsem evidência");
  const { loop, events } = limitLoop(llm, 3);
  const r = await loop.run({ ...profile(20), finalVerdict: true }, explorationReg(), "revise");
  expect(r.reason).toBe("final_verdict");
  expect(r.ok).toBe(true);
  expect(r.output).toBe("REJECTED\nsem evidência");
  expect(llm.calls).toHaveLength(4);
  expect(llm.calls[3]?.tools).toBeNull();
  expect(events).toContain("exploration_limit");
  expect(events).toContain("agent_final_verdict");
});

test("C3: o prompt do turno final diz que critério sem evidência file:line vista é não atendido", async () => {
  const llm = readingLLM("REJECTED");
  const { loop } = limitLoop(llm);
  await loop.run({ ...profile(2), finalVerdict: true }, explorationReg(), "revise");
  const prompt = llm.calls[2]?.last ?? "";
  expect(prompt).toContain("no file:line evidence");
  expect(prompt).toContain("is not met");
  expect(prompt).toContain("APPROVED or REJECTED");
  // o prompt antigo mandava reprovar só o que contradiz — o contrário de "sem evidência = não atendido"
  expect(prompt).not.toContain("reject only when");
});

test("C4: finalReport dá um turno final sem ferramentas e devolve o relatório, ainda como não concluído", async () => {
  const llm = readingLLM("## Relatório\n- feito: X\n- pendente: Y");
  const { loop, events } = limitLoop(llm);
  const r = await loop.run({ ...profile(2), finalReport: true }, explorationReg(), "faça");
  expect(r.ok).toBe(false);
  expect(r.reason).toBe("max_iterations");
  expect(r.output).toBe("## Relatório\n- feito: X\n- pendente: Y");
  expect(r.iterations).toBe(3);
  expect(llm.calls).toHaveLength(3);
  expect(llm.calls[2]?.tools).toBeNull();
  expect(llm.calls[2]?.last).toContain("[final report]");
  expect(llm.calls[2]?.last).toMatch(/unfinished/i);
  expect(events).toContain("agent_final_report");
  // histórico fecha com a resposta do turno final
  expect(loop.messages.at(-1)).toMatchObject({ role: "assistant" });
});

test("C4: finalReport no limite de exploração mantém o motivo exploration_limit", async () => {
  const llm = readingLLM("relatório parcial");
  const { loop } = limitLoop(llm, 2);
  const r = await loop.run({ ...profile(20), finalReport: true }, explorationReg(), "faça");
  expect(r).toMatchObject({ ok: false, reason: "exploration_limit", output: "relatório parcial" });
  expect(llm.calls.at(-1)?.tools).toBeNull();
});

test("C4: finalReport com resposta vazia cai na mensagem do limite", async () => {
  const llm = readingLLM("");
  const { loop } = limitLoop(llm);
  const r = await loop.run({ ...profile(2), finalReport: true }, explorationReg(), "faça");
  expect(r).toMatchObject({
    ok: false,
    reason: "max_iterations",
    output: "iteration limit reached",
  });
});

test("C4: perfil com output_schema pede o JSON do schema no turno final e nunca sai ok", async () => {
  const llm = readingLLM('{"done": false, "notes": "faltou Y"}');
  const { loop } = limitLoop(llm);
  const r = await loop.run(
    {
      ...profile(2),
      finalReport: true,
      requireCompletion: true,
      outputSchema: { type: "object", properties: { done: { type: "boolean" } } },
    },
    explorationReg(),
    "julgue",
  );
  expect(r.ok).toBe(false);
  expect(r.reason).toBe("max_iterations");
  expect(r.output).toBe('{"done": false, "notes": "faltou Y"}');
  const prompt = llm.calls[2]?.last ?? "";
  expect(prompt).toContain("output_schema");
  expect(prompt).toMatch(/never report success/i);
});

test("C4: sem finalReport/finalVerdict o limite segue sem turno extra", async () => {
  const llm = readingLLM("x");
  const { loop, events } = limitLoop(llm);
  const r = await loop.run(profile(2), explorationReg(), "faça");
  expect(r).toMatchObject({
    ok: false,
    reason: "max_iterations",
    output: "iteration limit reached",
  });
  expect(llm.calls).toHaveLength(2);
  expect(events).not.toContain("agent_final_report");
});

// Run 20261009T002344-b53543: o completion-judge (gpt-oss no fallback) respondeu 14 vezes seguidas
// sem ferramenta e sem complete_task; cada resposta virava um completion_nudge e outra chamada.
// Teto: MAX_STALLED_NUDGES cutucadas seguidas; a resposta seguinte sem ferramenta encerra.
test("stall: require_completion que só responde texto para após 2 cutucadas (stalled_no_tool_calls)", async () => {
  expect(MAX_STALLED_NUDGES).toBe(2);
  const llm = new FakeLLM(
    Array.from({ length: 10 }, () => reply({ content: "acho que está ok", model: "oss" })),
  );
  const { loop, events } = eventsLoop(llm);
  const r = await loop.run(
    { ...profile(20), requireCompletion: true },
    new ToolRegistry(),
    "julgue",
  );
  expect(r).toMatchObject({ ok: false, reason: "stalled_no_tool_calls", iterations: 3 });
  expect(llm.seen).toHaveLength(3);
  expect(kinds(events, "completion_nudge")).toHaveLength(2);
  expect(kinds(events, "agent_stalled")[0]).toMatchObject({ agent: "t", model: "oss", turns: 3 });
});

test("stall: uma chamada de ferramenta zera a contagem", async () => {
  const text = () => reply({ content: "pensando" });
  const llm = new FakeLLM([
    text(),
    text(),
    reply({ toolCalls: [{ id: "a", name: "read_file", arguments: "{}" }] }),
    text(),
    text(),
    reply({ toolCalls: [{ id: "c", name: "complete_task", arguments: '{"summary":"ok"}' }] }),
  ]);
  const { loop, events } = eventsLoop(llm);
  const r = await loop.run({ ...profile(20), requireCompletion: true }, explorationReg(), "faça");
  expect(r).toMatchObject({ ok: true, reason: "completed" });
  expect(kinds(events, "completion_nudge")).toHaveLength(4);
  expect(kinds(events, "agent_stalled")).toHaveLength(0);
});

test("stall: final_report ganha UM turno final sem ferramentas e segue não concluído", async () => {
  const finals: string[] = [];
  let talk = 0;
  const stalling: AgentLike = {
    async complete(messages: Message[], tools?: unknown) {
      if (tools === null) {
        finals.push(String(messages.at(-1)?.content ?? ""));
        return reply({ content: "relatório: não verifiquei nada" });
      }
      talk += 1;
      return reply({ content: "sem ferramenta" });
    },
  };
  const { loop, events } = eventsLoop(stalling);
  const r = await loop.run(
    { ...profile(20), requireCompletion: true, finalReport: true },
    new ToolRegistry(),
    "julgue",
  );
  expect(r).toMatchObject({ ok: false, reason: "stalled_no_tool_calls" });
  expect(r.output).toBe("relatório: não verifiquei nada");
  expect(talk).toBe(3);
  expect(finals).toHaveLength(1);
  expect(finals[0]).toContain("[final report]");
  expect(kinds(events, "agent_final_report")).toHaveLength(1);
});

test("stall: final_verdict NÃO ganha turno de veredito — juiz que travou não aprova", async () => {
  let calls = 0;
  const stalling: AgentLike = {
    async complete() {
      calls += 1;
      return reply({ content: "APPROVED" });
    },
  };
  const { loop } = eventsLoop(stalling);
  const r = await loop.run(
    { ...profile(20), requireCompletion: true, finalVerdict: true },
    new ToolRegistry(),
    "revise",
  );
  expect(r).toMatchObject({ ok: false, reason: "stalled_no_tool_calls" });
  expect(calls).toBe(3);
});

// SPEC-0013 Q54.4 (2026-10-12): alias do proxy com candidato único executa a ferramenta real;
// gates, repetição e eventos veem o nome real.
test("Q54.4: alias único executa, emite tool_alias_resolved e tool_call com o nome real", async () => {
  const llm = new FakeLLM([
    same("wagon_run_command", "a1", '{"cmd":"ls"}'),
    reply({ content: "fim" }),
  ]);
  const { loop, events } = eventsLoop(llm);
  const { reg, ran } = countingReg();
  const r = await loop.run(profile(), reg, "faça");
  expect(r.reason).toBe("completed");
  expect(ran).toEqual(["run_command"]);
  expect(kinds(events, "tool_alias_resolved")).toEqual([
    expect.objectContaining({ agent: "t", alias: "wagon_run_command", tool: "run_command" }),
  ]);
  expect(kinds(events, "tool_call")[0]).toMatchObject({ tool: "run_command" });
  const msg = llm.seen[1]!.find((m) => m.role === "tool" && m.tool_call_id === "a1");
  expect(String(msg?.content)).toEndWith("(called as `wagon_run_command`; ran `run_command`)");
});

test("Q54.4: nome desconhecido sem candidato único segue recusado, sem evento de alias", async () => {
  const llm = new FakeLLM([same("meadow_read_file", "a1"), reply({ content: "fim" })]);
  const { loop, events } = eventsLoop(llm);
  const { reg, ran } = countingReg();
  await loop.run(profile(), reg, "faça");
  expect(ran).toEqual([]);
  expect(kinds(events, "tool_alias_resolved")).toHaveLength(0);
  const msg = llm.seen[1]!.find((m) => m.role === "tool" && m.tool_call_id === "a1");
  expect(String(msg?.content)).toMatch(/^ERROR: unknown tool 'meadow_read_file'/);
});

test("Q54.4: hook e permissão veem o nome real; alias de chamada bloqueada segue bloqueado", async () => {
  const { HookRegistry, BEFORE_TOOL_CALL } = await import("../../src/hooks/registry.ts");
  const hooks = new HookRegistry();
  const hookSaw: string[] = [];
  hooks.on(BEFORE_TOOL_CALL, (name: string) => {
    hookSaw.push(name);
    return name === "write_file" ? { allow: false, arguments: null, reason: "vetado" } : null;
  });
  const permSaw: string[] = [];
  const permissions = {
    check: (tool: string) => {
      permSaw.push(tool);
      return tool === "run_command"
        ? ({ allow: false, result: "BLOCKED: no shell" } as const)
        : ({ allow: true } as const);
    },
  };
  const llm = new FakeLLM([
    reply({
      toolCalls: [
        { id: "h", name: "sign_write_file", arguments: '{"path":"a"}' },
        { id: "p", name: "wagon_run_command", arguments: '{"cmd":"rm"}' },
      ],
    }),
    reply({ content: "fim" }),
  ]);
  const { loop, events } = eventsLoop(llm, { hooks, permissions });
  const { reg, ran } = countingReg();
  await loop.run(profile(), reg, "faça");
  expect(ran).toEqual([]);
  expect(hookSaw).toEqual(["write_file", "run_command"]);
  expect(permSaw).toEqual(["run_command"]);
  expect(kinds(events, "tool_call_blocked").map((e) => e.tool)).toEqual([
    "write_file",
    "run_command",
  ]);
  const tool = (id: string) =>
    String(llm.seen[1]!.find((m) => m.role === "tool" && m.tool_call_id === id)?.content);
  expect(tool("h")).toStartWith("BLOCKED: hook: vetado");
  expect(tool("p")).toStartWith("BLOCKED: no shell");
});

test("Q54.4: repetição conta alias e nome real como a mesma ferramenta", async () => {
  const llm = new FakeLLM(
    Array.from({ length: 6 }, (_, k) => same(k % 2 ? "run_command" : "wagon_run_command", `c${k}`)),
  );
  const { loop, events } = eventsLoop(llm);
  const r = await loop.run(profile(20), countingReg().reg, "faça");
  expect(r.reason).toBe("repetition_limit");
  expect(kinds(events, "repetition_limit")[0]).toMatchObject({ tool: "run_command", count: 5 });
});

test("Q54.4: alias de complete_task encerra com require_completion", async () => {
  const llm = new FakeLLM([
    reply({
      toolCalls: [{ id: "c", name: "meadow_complete_task", arguments: '{"summary":"feito"}' }],
    }),
  ]);
  const { loop, events } = eventsLoop(llm);
  const r = await loop.run({ ...profile(), requireCompletion: true }, new ToolRegistry(), "faça");
  expect(r).toMatchObject({ ok: true, output: "feito", reason: "completed" });
  expect(kinds(events, "tool_alias_resolved")[0]).toMatchObject({ tool: "complete_task" });
});

test("agent_start lista as skills eager que entraram no prompt (blocos <skill name>), sem campo quando não há", async () => {
  expect(
    eagerSkillsIn(
      's\n\n<skill name="wiki">\ncorpo <skill name="x"> no meio\n</skill>\n\n<skill name="tdd">\nb\n</skill>',
    ),
  ).toEqual(["wiki", "tdd"]);
  const seen: Record<string, unknown>[] = [];
  const log = new EventLog(tmp(), { echo: false, subscribers: [(event) => seen.push(event)] });
  const withEager = { ...profile(), systemPrompt: 's\n\n<skill name="wiki">\nW\n</skill>' };
  await new AgentLoop(
    new FakeLLM([reply({ content: "ok" })]),
    log,
    new Spend(),
    defaultBudget(),
  ).run(withEager, new ToolRegistry(), "faça");
  await new AgentLoop(
    new FakeLLM([reply({ content: "ok" })]),
    log,
    new Spend(),
    defaultBudget(),
  ).run(profile(), new ToolRegistry(), "faça");
  const starts = seen.filter((e) => e.kind === "agent_start");
  expect(starts[0]?.eagerSkills).toEqual(["wiki"]);
  expect(starts[1]).not.toHaveProperty("eagerSkills");
});

// --- D1 (auditoria de desfechos): última chamada no limite de exploração sem escrita ---
const lastCalls = (msgs: Message[]) =>
  msgs.filter((m) => m.role === "user" && String(m.content).startsWith("[exploration] Last call"));

test("D1 — no limite sem escrita, uma última chamada; a escrita nela salva o run", async () => {
  const llm = new FakeLLM([...reads(4), call("write_file", "w1"), reply({ content: "fim" })]);
  const { loop, events } = explorationLoop(llm, 0, 4, "tool_result");
  const r = await loop.run(profile(20), explorationReg(), "faça", { explorationLastCall: true });
  expect(r.ok).toBe(true);
  expect(r.reason).toBe("completed");
  expect(kinds(events, "exploration_last_call")).toEqual([
    expect.objectContaining({ agent: "t", reads: 4, iteration: 4 }),
  ]);
  expect(kinds(events, "exploration_limit")).toHaveLength(0);
  // a 5ª chamada ao modelo já vê o pedido, com as ferramentas de sempre
  expect(lastCalls(llm.seen[4] ?? [])).toHaveLength(1);
  const text = String(lastCalls(loop.messages)[0]?.content);
  expect(text).toContain("write_file/edit_file");
  expect(text).toContain("state what blocks it");
});

test("D1 — última chamada que só lê encerra com exploration_limit, como antes", async () => {
  const llm = new FakeLLM([...reads(6), reply({ content: "fim" })]);
  const { loop, events } = explorationLoop(llm, 0, 4, "tool_result");
  const r = await loop.run(profile(20), explorationReg(), "faça", { explorationLastCall: true });
  expect(r.ok).toBe(false);
  expect(r.reason).toBe("exploration_limit");
  expect(r.iterations).toBe(5);
  expect(llm.seen).toHaveLength(5);
  expect(kinds(events, "exploration_last_call")).toHaveLength(1);
  expect(kinds(events, "exploration_limit")).toHaveLength(1);
  expect(loop.messages.at(-1)?.role).toBe("tool");
});

test("D1 — última chamada respondida só com texto encerra com exploration_limit e o motivo", async () => {
  const llm = new FakeLLM([...reads(4), reply({ content: "BLOCKED-BY src/x.ts:3 is read-only" })]);
  const { loop, events } = explorationLoop(llm, 0, 4, "tool_result");
  const r = await loop.run(profile(20), explorationReg(), "faça", { explorationLastCall: true });
  expect(r.ok).toBe(false);
  expect(r.reason).toBe("exploration_limit");
  expect(r.output).toContain("BLOCKED-BY src/x.ts:3 is read-only");
  expect(kinds(events, "exploration_limit")).toEqual([expect.objectContaining({ lastCall: true })]);
});

test("D1 — sem a opção, ou com escrita anterior, nada muda: encerra no limite", async () => {
  const plain = explorationLoop(new FakeLLM([...reads(6)]), 0, 4, "tool_result");
  const r1 = await plain.loop.run(profile(20), explorationReg(), "faça");
  expect(r1.reason).toBe("exploration_limit");
  expect(r1.iterations).toBe(4);
  expect(kinds(plain.events, "exploration_last_call")).toHaveLength(0);

  const wrote = explorationLoop(
    new FakeLLM([call("write_file", "w0"), ...reads(6)]),
    0,
    4,
    "tool_result",
  );
  const r2 = await wrote.loop.run(profile(20), explorationReg(), "faça", {
    explorationLastCall: true,
  });
  expect(r2.reason).toBe("exploration_limit");
  expect(r2.iterations).toBe(5);
  expect(kinds(wrote.events, "exploration_last_call")).toHaveLength(0);
});
