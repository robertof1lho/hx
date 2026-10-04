import { expect, test } from "bun:test";
// paridade: reference/tests/test_session.py
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Message } from "../../src/kernel/llm.ts";
import {
  AgentSession,
  Cancel,
  Channel,
  type LoopLike,
  Steering,
} from "../../src/orchestrator/session.ts";
import type { AgentProfile } from "../../src/subagents/profiles.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import { fakeOps } from "../fake-ops.ts";

test("D11: portões da sessão rodam pelo Operations configurado", async () => {
  const ops = fakeOps();
  const queue: Turn[] = [{ output: "editei", mutated: true }];
  const s = new AgentSession({
    loopFactory: (cancel, _onChunk, steering) => new FakeLoop(queue, cancel, steering),
    gates: [{ name: "testes", cmd: "bun test" }],
    projectRoot: tmp(),
    channel: new Channel(),
    profile: profile(),
    tools: new ToolRegistry(),
    ops,
  });
  const r = await s.send("faça");
  expect(ops.cmds).toEqual(["bun test"]);
  expect(r.outcome).toBe("settled");
});

const tmp = () => mkdtempSync(join(tmpdir(), "hx-sess-"));
const profile = (): AgentProfile => ({
  name: "manager",
  description: "d",
  model: null,
  tools: [],
  systemPrompt: "voce e o gerente",
  maxIterations: 10,
  runtime: "model",
  eagerSkills: [],
});

// Loop fake: roda um "script" de turnos. Cada entrada diz o que aconteceu neste send().
type Turn = {
  reason?: string;
  output?: string;
  mutated?: boolean;
  push?: string;
  throw?: string;
  compactTo?: number;
};
class FakeLoop implements LoopLike {
  messages: Message[] = [];
  mutated = false;
  constructor(
    private turns: Turn[],
    readonly cancel: Cancel,
    readonly steering: Steering,
  ) {}
  async run(
    _p: AgentProfile,
    _t: ToolRegistry,
    _task: string,
    opts: { continueFrom?: Message[] } = {},
  ) {
    this.messages = opts.continueFrom ?? [];
    const turn = this.turns.shift() ?? { reason: "completed", output: "" };
    if (turn.throw) throw new Error(turn.throw);
    if (turn.compactTo !== undefined) {
      // Espelha o que a compactação de contexto faz: troca this.messages por um
      // array NOVO e mais curto.
      this.messages = this.messages.slice(0, turn.compactTo);
    }
    if (turn.push) this.messages.push({ role: "assistant", content: turn.push });
    this.mutated = turn.mutated ?? false;
    for (const q of this.steering.drain()) {
      this.messages.push({ role: "user", content: `[steering] ${q}` });
    }
    return {
      ok: turn.reason === undefined || turn.reason === "completed",
      output: turn.output ?? "",
      iterations: 1,
      reason: turn.reason ?? "completed",
    };
  }
}

function session(turnsPerSend: Turn[][], gatesPass = true, maxCorrections = 3) {
  const channel = new Channel();
  const items: unknown[] = [];
  channel.subscribe((it) => items.push(it));
  const queue: Turn[] = turnsPerSend.flat();
  const s = new AgentSession({
    loopFactory: (cancel, _onChunk, steering) => new FakeLoop(queue, cancel, steering),
    gates: gatesPass ? [] : [{ name: "t", cmd: "false" }],
    projectRoot: tmp(),
    channel,
    profile: profile(),
    tools: new ToolRegistry(),
    systemPrompt: "voce e o gerente",
    context: "<contexto>",
    maxCorrections,
  });
  return { s, items, channel };
}

test("D2: messages sobrevivem entre sends; system + contexto semeados uma vez", async () => {
  const { s } = session([[{ output: "primeiro" }], [{ output: "segundo" }]]);
  await s.send("oi");
  expect(s.messages[0]).toEqual({ role: "system", content: "voce e o gerente" });
  expect(s.messages[1]).toEqual({ role: "user", content: "<contexto>\n\noi" });
  const lenApos1 = s.messages.length;
  await s.send("de novo");
  // 2º send NÃO re-semeia system nem contexto
  expect(s.messages.filter((m) => m.role === "system").length).toBe(1);
  expect(s.messages[lenApos1]).toEqual({ role: "user", content: "de novo" });
});

test("D3: reason interrupted → SendResult interrompido, messages preservadas", async () => {
  const { s, items } = session([[{ reason: "interrupted" }]]);
  const res = await s.send("faça");
  expect(res.outcome).toBe("interrupted");
  expect(s.messages.some((m) => m.role === "user" && m.content === "<contexto>\n\nfaça")).toBe(
    true,
  );
  expect(items.at(-1)).toEqual({ kind: "send_result", res });
});

test("reason budget_exceeded → halted_budget", async () => {
  const { s } = session([[{ reason: "budget_exceeded" }]]);
  expect((await s.send("x")).outcome).toBe("halted_budget");
});

test("HTTP 429 vira resultado failed amigável e nunca rejeita send", async () => {
  const channel = new Channel();
  const items: unknown[] = [];
  channel.subscribe((item) => items.push(item));
  const s = new AgentSession({
    loopFactory: () => ({
      messages: [],
      mutated: false,
      run: async () => {
        throw new Error(
          'HTTP 429 do proxy: {"code":"model_cooldown","model":"claude-haiku","reset_time":"24m2s"}',
        );
      },
    }),
    gates: [],
    projectRoot: tmp(),
    channel,
    profile: profile(),
    tools: new ToolRegistry(),
  });
  const result = await s.send("oi");
  expect(result).toEqual({
    outcome: "failed",
    gateSummary: null,
    text: "Sem créditos disponíveis para claude-haiku. Tente novamente em 24m2s.",
  });
  expect(items.at(-1)).toEqual({ kind: "send_result", res: result });
});

test("I1: send() faz rollback do turno de usuário quando o loop lança", async () => {
  const channel = new Channel();
  let calls = 0;
  const s = new AgentSession({
    loopFactory: (cancel, _onChunk, steering) => {
      const loop: LoopLike = {
        cancel,
        steering,
        messages: [],
        mutated: false,
        async run(_p, _t, _task, opts: { continueFrom?: Message[] } = {}) {
          calls += 1;
          loop.messages = opts.continueFrom ?? [];
          if (calls === 1) throw new Error("proxy fora do ar");
          return { ok: true, output: "feito", iterations: 1, reason: "completed" };
        },
      } as LoopLike;
      return loop;
    },
    gates: [],
    projectRoot: tmp(),
    channel,
    profile: profile(),
    tools: new ToolRegistry(),
    systemPrompt: "voce e o gerente",
    context: "<contexto>",
  });

  const first = await s.send("primeira tentativa");
  expect(first.outcome).toBe("failed");

  const second = await s.send("tarefa real");
  expect(second.outcome).toBe("settled");

  const users = s.messages.filter((m) => m.role === "user");
  expect(users.length).toBe(1);
  expect(users[0]?.content).toBe("<contexto>\n\ntarefa real");
});

test("I2: retry de correção que lança → histórico mutado é preservado (sem rollback)", async () => {
  const { s } = session(
    [
      [
        { output: "t1", mutated: true, push: "trabalho da iteração 1" },
        { throw: "proxy caiu na retry de correção" },
      ],
    ],
    false,
  );

  const first = await s.send("primeira");
  expect(first.outcome).toBe("failed");
  // advanced === true na retry de correção: o histórico mutado (incluindo o
  // turno "[validation failed]" e as mensagens da iteração 1) é MANTIDO.
  expect(
    s.messages.some(
      (m) => m.role === "user" && String(m.content).startsWith("[validation failed]"),
    ),
  ).toBe(true);
  expect(
    s.messages.some((m) => m.role === "assistant" && m.content === "trabalho da iteração 1"),
  ).toBe(true);

  const second = await s.send("outra");
  expect(second.outcome).toBe("settled");

  // hadUserTurn continuou true: "outra" NÃO re-semeia o bloco <contexto>.
  const users = s.messages.filter((m) => m.role === "user");
  expect(users.at(-1)?.content).toBe("outra");
  expect(s.messages.filter((m) => m.role === "system").length).toBe(1);
});

test("I3: loop.run que compacta this.messages para um array novo e menor não gera furo no rollback", async () => {
  const { s } = session(
    [
      [
        { output: "t1", mutated: true, compactTo: 1 },
        { throw: "proxy caiu depois da compactação" },
      ],
    ],
    false,
  );

  const res = await s.send("primeira");
  expect(res.outcome).toBe("failed");

  // Sem furos: nenhum slot undefined/null e todo item tem role string.
  expect(s.messages.every((m) => m !== undefined && m !== null && typeof m.role === "string")).toBe(
    true,
  );
  // Comprimento é o que a compactação deixou (1) + o feedback "[validation failed]"
  // empurrado antes da 2ª iteração — sem padding até restoreLen.
  expect(s.messages.length).toBe(2);
});

test("assentou sem mutar → settled sem rodar gates", async () => {
  const { s } = session([[{ output: "pronto", mutated: false }]], false);
  const res = await s.send("x");
  expect(res.outcome).toBe("settled");
  expect(res.gateSummary).toBeNull();
  expect(res.text).toBe("pronto");
});

test("D5: mutou + gates passam → settled com gateSummary", async () => {
  const { s } = session([[{ output: "fiz", mutated: true }]], true);
  const res = await s.send("x");
  expect(res.outcome).toBe("settled");
  expect(res.gateSummary).toBe(""); // runGates([]) → summary() vazio
});

test("D5: mutou + gates falham → corrige até o teto → halted_max_corrections", async () => {
  const { s } = session(
    [
      [
        { output: "t1", mutated: true },
        { output: "t2", mutated: true },
        { output: "t3", mutated: true },
      ],
    ],
    false,
    2,
  );
  const res = await s.send("x");
  expect(res.outcome).toBe("halted_max_corrections");
  // 2 realimentações "[validation failed]" antes de desistir
  expect(
    s.messages.filter(
      (m) => m.role === "user" && String(m.content).startsWith("[validation failed]"),
    ).length,
  ).toBe(2);
});

test("Channel: subscribe recebe eventos, drain esvazia o buffer, unsubscribe para", async () => {
  const ch = new Channel();
  const seen: unknown[] = [];
  const off = ch.subscribe((it) => seen.push(it));
  ch.putEvent({ kind: "x" });
  ch.putChunk("abc");
  expect(seen.length).toBe(2);
  const drained = ch.drain();
  expect(drained.length).toBe(2);
  expect(ch.drain().length).toBe(0);
  off();
  ch.putChunk("depois");
  expect(seen.length).toBe(2);
});

test("Cancel e Steering: contratos básicos", () => {
  const c = new Cancel();
  expect(c.aborted).toBe(false);
  c.abort();
  expect(c.aborted).toBe(true);
  c.reset();
  expect(c.aborted).toBe(false);
  const st = new Steering();
  st.push("a");
  st.push("b");
  expect(st.length).toBe(2);
  expect(st.drain()).toEqual(["a", "b"]);
  expect(st.length).toBe(0);
  expect(st.drain()).toEqual([]);
});

test("U3 (D10): Ctrl+C esvazia a fila de steering — o próximo send() não vê o texto", async () => {
  const { s } = session([[{ output: "ok" }]]);
  s.steering.push("enfileirado antes do cancel");
  s.cancel.abort();
  await s.send("novo pedido");
  expect(s.messages.some((m) => String(m.content).includes("enfileirado antes do cancel"))).toBe(
    false,
  );
  expect(s.steering.length).toBe(0);
});

test("steering sem cancelamento continua chegando ao loop", async () => {
  const { s } = session([[{ output: "ok" }]]);
  s.steering.push("correção de rota");
  await s.send("pedido");
  expect(s.messages.some((m) => m.content === "[steering] correção de rota")).toBe(true);
});

test("U4 (D12): exceção no turno vira resultado de erro no Channel e a sessão segue utilizável", async () => {
  const { s, items } = session([[{ throw: "HTTP 401 do proxy" }], [{ output: "voltei" }]]);
  const first = await s.send("primeiro");
  expect(first.outcome).toBe("failed");
  expect(first.text).toContain("HTTP 401 do proxy");
  expect(items.at(-1)).toEqual({ kind: "send_result", res: first });
  const second = await s.send("segundo");
  expect(second).toEqual({ outcome: "settled", gateSummary: null, text: "voltei" });
});
