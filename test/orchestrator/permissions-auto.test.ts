// SPEC-0013 Q54 (critérios 4 e 6): modo auto de ponta a ponta no Orchestrator — workflow e
// --agentic (chamada do filho incluída), espera que não conta como ociosa (Q51), interrupção
// durante a espera e o padrão strict intacto. LLM falso; o "operador" decide pelo arquivo.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config.ts";
import type { LLMReply, Message } from "../../src/kernel/llm.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";
import { decideApproval, listPending } from "../../src/permissions/approvals.ts";

const hasShell = Bun.which("sh") !== null;

function projeto(mode: "auto" | "strict" | null): string {
  const d = mkdtempSync(join(tmpdir(), "hx-perm-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  const tools = "write_file, read_file, run_command, delegate";
  for (const n of ["main", "manager", "worker"]) {
    writeFileSync(
      join(d, ".ai", "agents", `${n}.md`),
      `---\nname: ${n}\ndescription: d\ntools: ${tools}\n---\nprompt de ${n}\n`,
    );
  }
  const budget = "max_wall_seconds = 60\nmax_idle_seconds = 1\n";
  const perm = mode ? `[permissions]\nmode = "${mode}"\napproval_timeout_s = 30\n` : "";
  writeFileSync(
    join(d, "config.toml"),
    `[operations]\nbackend = "local"\n[models]\nmain = "fake/coder"\n[budget]\n${budget}[budget_agentic]\n${budget}[tools]\nallow_commands = ["ls"]\n[validation]\nreview_enabled = false\n${perm}`,
  );
  return d;
}

const reply = (o: Partial<LLMReply>): LLMReply => ({
  content: null,
  toolCalls: [],
  raw: null,
  usage: { inputTokens: 10, outputTokens: 10, costUsd: 0 },
  provider: null,
  ...o,
});
const tc = (id: string, name: string, args: object) => ({
  id,
  name,
  arguments: JSON.stringify(args),
});
const echo = (id: string) => reply({ toolCalls: [tc(id, "run_command", { command: "echo oi" })] });

class ScriptedLLM {
  defaultModel = "fake/coder";
  seen: Message[][] = [];
  constructor(private script: LLMReply[]) {}
  async complete(m: Message[]): Promise<LLMReply> {
    this.seen.push(structuredClone(m));
    return this.script.shift() ?? reply({ content: "fim" });
  }
}

async function orch(dir: string, llm: ScriptedLLM, permissionMode?: "auto" | "strict") {
  const o = new Orchestrator(await loadConfig(dir), {
    echo: false,
    ...(permissionMode ? { permissionMode } : {}),
  });
  o.llm = llm as never;
  o.rebuildRegistry();
  const events: Record<string, unknown>[] = [];
  o.log.subscribers.push((r) => events.push(r));
  return { o, events };
}

/** O operador: espera um pedido pendente, aguarda `afterMs` e decide. */
async function operador(
  o: Orchestrator,
  afterMs: number,
  decide: (runDir: string, id: string) => void,
): Promise<string> {
  for (;;) {
    const [p] = listPending(o.cfg.runsDir);
    if (p) {
      await Bun.sleep(afterMs);
      decide(o.runDir, p.approvalId);
      return p.agent;
    }
    await Bun.sleep(20);
  }
}

const toolResults = (llm: ScriptedLLM): string[] =>
  (llm.seen.at(-1) ?? []).filter((m) => m.role === "tool").map((m) => String(m.content));

test.skipIf(!hasShell)(
  "Q54.4/Q54.6 workflow: espera de 2,5 s com max_idle 1 s não dá halted_idle; aprovado roda",
  async () => {
    const llm = new ScriptedLLM([echo("1"), reply({ content: "pronto" })]);
    const { o, events } = await orch(projeto("auto"), llm);
    const [s, agent] = await Promise.all([
      o.run("diga oi"),
      operador(o, 2500, (dir, id) => decideApproval(dir, id, { approved: true })),
    ]);
    expect(agent).toBe("main");
    expect(s.outcome).toBe("completed");
    expect(events.some((e) => e.kind === "idle_limit")).toBe(false);
    expect(events.some((e) => e.kind === "approval_granted")).toBe(true);
    expect(toolResults(llm).some((r) => r.startsWith("exit=0") && r.includes("oi"))).toBe(true);
  },
  20_000,
);

test.skipIf(!hasShell)(
  "Q54.6 --agentic: a chamada do filho delegado pede aprovação; negada vira BLOCKED no filho",
  async () => {
    const llm = new ScriptedLLM([
      reply({ toolCalls: [tc("1", "delegate", { agent: "worker", task: "t" })] }),
      echo("w1"), // o worker
      reply({ content: "não deu" }), // o worker
      reply({ content: "relatei" }), // o gerente
    ]);
    const { o, events } = await orch(projeto(null), llm, "auto");
    const [s, agent] = await Promise.all([
      o.runAgentic("delegue"),
      operador(o, 0, (dir, id) =>
        decideApproval(dir, id, { approved: false, reason: "agora não" }),
      ),
    ]);
    expect(agent).toBe("worker");
    expect(events.find((e) => e.kind === "approval_denied")).toMatchObject({
      agent: "worker",
      reason: "agora não",
    });
    const workerTurn = llm.seen[2] ?? [];
    expect(
      workerTurn.some(
        (m) =>
          m.role === "tool" &&
          String(m.content).startsWith("BLOCKED: denied by the operator: agora não"),
      ),
    ).toBe(true);
    expect(s.outcome).not.toBe("halted_idle");
  },
  20_000,
);

test("Q54.4 interrupção (S1) durante a espera → halted_user, pedido fechado", async () => {
  const llm = new ScriptedLLM([echo("1")]);
  const { o, events } = await orch(projeto("auto"), llm);
  const [s] = await Promise.all([o.run("diga oi"), operador(o, 100, () => o.interrupt("SIGINT"))]);
  expect(s.outcome).toBe("halted_user");
  expect(events.find((e) => e.kind === "approval_denied")).toMatchObject({ by: "interrupted" });
  expect(listPending(o.cfg.runsDir)).toEqual([]);
}, 20_000);

test("Q54.1 padrão strict: fora da allowlist é BLOCKED com o caminho do operador, sem pedido", async () => {
  const llm = new ScriptedLLM([echo("1"), reply({ content: "pronto" })]);
  const { o, events } = await orch(projeto(null), llm);
  expect(o.permissionMode).toBe("strict");
  await o.run("diga oi");
  expect(events.some((e) => e.kind === "approval_requested")).toBe(false);
  const blocked = toolResults(llm).find((r) => r.startsWith("BLOCKED:"));
  expect(blocked).toContain("is not in the allowlist");
  expect(blocked).toContain('[permissions] mode = "auto"');
  expect(blocked).not.toContain("Ask the human to authorize it.");
});
