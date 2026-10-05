// SPEC-0013 Q54 (critérios 3 e 4): aprovação humana no modo auto — pausa, aprova/nega,
// timeout, interrupção, eventos e watchdog ocioso. LLM falso e relógio falso.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HookRegistry } from "../../src/hooks/registry.ts";
import { Spend, defaultBudget } from "../../src/kernel/budget.ts";
import { EventLog } from "../../src/kernel/events.ts";
import { watchIdle } from "../../src/kernel/idle.ts";
import type { LLMReply, Message } from "../../src/kernel/llm.ts";
import { AgentLoop } from "../../src/kernel/loop.ts";
import {
  type ApprovalRecord,
  Approver,
  type ApproverOptions,
  decideApproval,
  listPending,
  readApproval,
  writeRequest,
} from "../../src/permissions/approvals.ts";
import { type ToolContext, ToolRegistry } from "../../src/tools/registry.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "hx-approvals-"));
const reply = (o: Partial<LLMReply>): LLMReply => ({
  content: null,
  toolCalls: [],
  raw: null,
  usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 },
  provider: null,
  ...o,
});
const profile = {
  name: "main",
  description: "d",
  model: null,
  tools: [],
  systemPrompt: "s",
  maxIterations: 5,
  runtime: "model",
  eagerSkills: [],
};
class FakeLLM {
  seen: Message[][] = [];
  constructor(private script: LLMReply[]) {}
  async complete(messages: Message[]) {
    this.seen.push(structuredClone(messages));
    return this.script.shift() ?? reply({ content: "fim" });
  }
}
const events = (log: EventLog) =>
  readFileSync(log.path, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as Record<string, unknown>);

/** Relógio falso: `sleep` avança o tempo e roda `onPoll` (o "operador"). */
function fakeClock(onPoll: (n: number) => void = () => {}) {
  let t = 1_000_000;
  let polls = 0;
  return {
    now: () => t,
    sleep: async (ms: number) => {
      t += ms;
      polls += 1;
      onPoll(polls);
    },
  };
}

function setup(onPoll: (log: EventLog, n: number) => void, extra: Partial<ApproverOptions> = {}) {
  const runDir = join(tmp(), "run-1");
  const log = new EventLog(runDir, { echo: false });
  const clock = fakeClock((n) => onPoll(log, n));
  const approver = new Approver(log, {
    policy: { allowPrefixes: ["ls"], backend: "local", projectRoot: "/proj" },
    timeoutS: 60,
    pollMs: 1000,
    notify: () => {},
    ...clock,
    ...extra,
  });
  const ran: { command: string; permitted: boolean | undefined }[] = [];
  const reg = new ToolRegistry([
    {
      name: "run_command",
      description: "d",
      parameters: { type: "object", properties: {}, required: ["command"] },
      mutates: true,
      fn: (a: Record<string, unknown>, ctx?: ToolContext) => {
        ran.push({ command: String(a.command), permitted: ctx?.permitted });
        return "exit=0\nok";
      },
    },
  ]);
  return { log, runDir, approver, reg, ran };
}

const pendingId = (log: EventLog): string =>
  String(events(log).find((e) => e.kind === "approval_requested")?.approvalId);

const callEcho = () =>
  reply({ toolCalls: [{ id: "c1", name: "run_command", arguments: '{"command":"echo hi"}' }] });

describe("Q54.3 a chamada pausa até a decisão", () => {
  test("aprovado → executa (permitted) e devolve o resultado; eventos com approvalId", async () => {
    const { log, runDir, approver, reg, ran } = setup((l, n) => {
      if (n === 2) decideApproval(l.runDir, pendingId(l), { approved: true });
    });
    const llm = new FakeLLM([callEcho(), reply({ content: "fim" })]);
    const loop = new AgentLoop(llm, log, new Spend(), defaultBudget(), { permissions: approver });
    const r = await loop.run(profile, reg, "faça");
    expect(r.ok).toBe(true);
    expect(ran).toEqual([{ command: "echo hi", permitted: true }]);
    const toolMsg = llm.seen[1]?.find((m) => m.role === "tool");
    expect(String(toolMsg?.content)).toBe("exit=0\nok");
    const evs = events(log);
    const req = evs.find((e) => e.kind === "approval_requested");
    expect(req).toMatchObject({ agent: "main", tool: "run_command", summary: "echo hi" });
    expect(String(req?.reason)).toContain("not in the allowlist");
    expect(evs.find((e) => e.kind === "approval_granted")?.approvalId).toBe(req?.approvalId);
    const rec = readApproval(runDir, String(req?.approvalId)) as ApprovalRecord;
    expect(rec.status).toBe("approved");
  });

  test("negado → BLOCKED com o motivo do operador, nada executa", async () => {
    const { log, approver, reg, ran } = setup((l, n) => {
      if (n === 1) {
        decideApproval(l.runDir, pendingId(l), { approved: false, reason: "não em prod" });
      }
    });
    const llm = new FakeLLM([callEcho(), reply({ content: "fim" })]);
    const loop = new AgentLoop(llm, log, new Spend(), defaultBudget(), { permissions: approver });
    await loop.run(profile, reg, "faça");
    expect(ran).toEqual([]);
    const toolMsg = llm.seen[1]?.find((m) => m.role === "tool");
    expect(String(toolMsg?.content)).toStartWith("BLOCKED: denied by the operator: não em prod");
    const denied = events(log).find((e) => e.kind === "approval_denied");
    expect(denied).toMatchObject({ reason: "não em prod", by: "operator" });
  });

  test("timeout → negado com motivo timeout (relógio falso, sem esperar de verdade)", async () => {
    const { log, runDir, approver, reg, ran } = setup(() => {});
    const llm = new FakeLLM([callEcho(), reply({ content: "fim" })]);
    const loop = new AgentLoop(llm, log, new Spend(), defaultBudget(), { permissions: approver });
    await loop.run(profile, reg, "faça");
    expect(ran).toEqual([]);
    const toolMsg = llm.seen[1]?.find((m) => m.role === "tool");
    expect(String(toolMsg?.content)).toStartWith("BLOCKED: denied by the operator: timeout");
    const rec = readApproval(runDir, pendingId(log));
    expect(rec).toMatchObject({
      status: "denied",
      decisionReason: "timeout",
      decidedBy: "timeout",
    });
  });

  test("allowlisted não pergunta; permitted vai à tool", async () => {
    const { log, approver, reg, ran } = setup(() => {
      throw new Error("não devia esperar");
    });
    const llm = new FakeLLM([
      reply({ toolCalls: [{ id: "c1", name: "run_command", arguments: '{"command":"ls"}' }] }),
      reply({ content: "fim" }),
    ]);
    const loop = new AgentLoop(llm, log, new Spend(), defaultBudget(), { permissions: approver });
    await loop.run(profile, reg, "faça");
    expect(ran).toEqual([{ command: "ls", permitted: true }]);
    expect(events(log).some((e) => e.kind === "approval_requested")).toBe(false);
  });

  test("ask de hook: strict bloqueia com o motivo do hook; auto pergunta; negação dura não pergunta", async () => {
    const hooks = new HookRegistry();
    hooks.on("before_tool_call", (_n: string, a: Record<string, unknown>) =>
      a.command === "ls" ? { allow: false, ask: true, reason: "BLOCKED: hook pede" } : null,
    );
    // strict (sem permissions)
    const s = setup(() => {});
    const llmS = new FakeLLM([
      reply({ toolCalls: [{ id: "c1", name: "run_command", arguments: '{"command":"ls"}' }] }),
    ]);
    await new AgentLoop(llmS, s.log, new Spend(), defaultBudget(), { hooks }).run(
      profile,
      s.reg,
      "x",
    );
    expect(String(llmS.seen[1]?.find((m) => m.role === "tool")?.content)).toBe(
      "BLOCKED: hook pede",
    );
    // auto: o mesmo ask vira pedido ao operador
    const a = setup((l, n) => {
      if (n === 1) decideApproval(l.runDir, pendingId(l), { approved: true });
    });
    const llmA = new FakeLLM([
      reply({ toolCalls: [{ id: "c1", name: "run_command", arguments: '{"command":"ls"}' }] }),
    ]);
    await new AgentLoop(llmA, a.log, new Spend(), defaultBudget(), {
      hooks,
      permissions: a.approver,
    }).run(profile, a.reg, "x");
    expect(a.ran).toHaveLength(1);
    expect(events(a.log).find((e) => e.kind === "approval_requested")?.reason).toBe(
      "BLOCKED: hook pede",
    );
    // negação dura depois de um ask: o operador nunca é consultado
    hooks.on("before_tool_call", () => ({ allow: false, reason: "BLOCKED: nunca" }));
    const d = setup(() => {
      throw new Error("não devia esperar");
    });
    const llmD = new FakeLLM([
      reply({ toolCalls: [{ id: "c1", name: "run_command", arguments: '{"command":"ls"}' }] }),
    ]);
    await new AgentLoop(llmD, d.log, new Spend(), defaultBudget(), {
      hooks,
      permissions: d.approver,
    }).run(profile, d.reg, "x");
    expect(String(llmD.seen[1]?.find((m) => m.role === "tool")?.content)).toBe("BLOCKED: nunca");
  });
});

describe("Q54.4 espera × interrupção × watchdog", () => {
  test("interrupção durante a espera encerra limpo (interrupted), sem executar", async () => {
    const ctl = new AbortController();
    const { log, runDir, approver, reg, ran } = setup((_l, n) => {
      if (n === 2) ctl.abort();
    });
    const llm = new FakeLLM([callEcho()]);
    const loop = new AgentLoop(llm, log, new Spend(), defaultBudget(), {
      permissions: approver,
      cancel: ctl.signal,
    });
    const r = await loop.run(profile, reg, "faça");
    expect(r.reason).toBe("interrupted");
    expect(ran).toEqual([]);
    expect(readApproval(runDir, pendingId(log))).toMatchObject({
      status: "denied",
      decidedBy: "interrupted",
    });
    // o turno fica fechado: todo tool_call tem resposta
    const tools = loop.messages.filter((m) => m.role === "tool");
    expect(tools).toHaveLength(1);
  });

  test("watchdog ocioso não dispara com aprovação pendente; volta a contar depois", async () => {
    const log = new EventLog(join(tmp(), "run-idle"), { echo: false });
    let fired = 0;
    const disarm = watchIdle(log, 0.1, () => {
      fired += 1;
    });
    log.emit("approval_requested", { approvalId: "a1" });
    await Bun.sleep(400);
    expect(fired).toBe(0);
    log.emit("approval_granted", { approvalId: "a1" });
    await Bun.sleep(400);
    expect(fired).toBe(1);
    disarm();
  });
});

describe("Q54.5 arquivo de decisão", () => {
  const rec = (runId: string, id: string, at: string): ApprovalRecord => ({
    approvalId: id,
    runId,
    status: "pending",
    agent: "main",
    tool: "run_command",
    summary: "git push",
    reason: "r",
    cwd: "/p",
    requestedAt: at,
  });

  test("decide só pendente; id desconhecido e id inválido dão erro; lista do mais novo", () => {
    const runs = tmp();
    writeRequest(join(runs, "r1"), rec("r1", "a1", "2026-10-05T10:00:00.000Z"));
    writeRequest(join(runs, "r2"), rec("r2", "b1", "2026-10-05T11:00:00.000Z"));
    writeRequest(join(runs, "r2"), rec("r2", "b2", "2026-10-05T09:00:00.000Z"));
    expect(listPending(runs).map((r) => r.approvalId)).toEqual(["b1", "a1", "b2"]);
    expect(listPending(runs, "r1").map((r) => r.approvalId)).toEqual(["a1"]);
    const out = decideApproval(join(runs, "r2"), "b1", { approved: false, reason: "não" });
    expect(out).toMatchObject({ status: "denied", decisionReason: "não", decidedBy: "operator" });
    expect(() => decideApproval(join(runs, "r2"), "b1", { approved: true })).toThrow(/já decidida/);
    expect(() => decideApproval(join(runs, "r2"), "zz", { approved: true })).toThrow(/não existe/);
    expect(() => decideApproval(join(runs, "r2"), "../x", { approved: true })).toThrow(/inválido/);
    expect(listPending(runs).map((r) => r.approvalId)).toEqual(["a1", "b2"]);
  });
});
