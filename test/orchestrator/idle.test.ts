// Trilha IDLE (SPEC-0013 Q51): limite de inatividade separado do tempo total. Nenhum evento
// do run por mais de `max_idle_seconds` → interrupção pelo caminho do S1 (aborta o fetch em
// curso, mata o processo da tool) e desfecho `halted_idle`, classe `env`, retomável. Eventos
// chegando além do limite ocioso (mas dentro do de parede) → o run segue.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import type { LLMReply, Message } from "../../src/kernel/llm.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";
import { loadResumeState } from "../../src/workflows/runner.ts";
import { esperarSemProcesso, sleepUnico } from "../proc-util.ts";

// ADR-0027 / SPEC-0014 W6: process groups and pgrep are POSIX-only (the kill-the-group checks use them).
const hasShell =
  process.platform !== "win32" && Bun.which("sh") !== null && Bun.which("pgrep") !== null;
const IDLE = 1;

function projeto(): string {
  const d = mkdtempSync(join(tmpdir(), "hx-idle-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  const tools = "write_file, read_file, run_command, delegate";
  for (const n of ["main", "manager", "worker"]) {
    writeFileSync(
      join(d, ".ai", "agents", `${n}.md`),
      `---\nname: ${n}\ndescription: d\ntools: ${tools}\n---\nprompt de ${n}\n`,
    );
  }
  const budget = `max_wall_seconds = 60\nmax_idle_seconds = ${IDLE}\n`;
  writeFileSync(
    join(d, "config.toml"),
    `[operations]\nbackend = "local"\n[models]\nmain = "fake/coder"\n[budget]\n${budget}[budget_agentic]\n${budget}[tools]\nallow_commands = ["sleep"]\n[validation]\nreview_enabled = false\n`,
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
const escreve = (n: number) =>
  reply({ toolCalls: [tc(`w${n}`, "write_file", { path: `f${n}.txt`, content: "ok" })] });

/** Passo do roteiro: resposta após `delayMs`, ou `"hang"` (só termina com o abort). */
type Step = { delayMs: number; reply: LLMReply } | "hang";

class ScriptedLLM {
  defaultModel = "fake/coder";
  constructor(private script: Step[]) {}
  async complete(
    _m: Message[],
    _t: unknown,
    _model: string | null,
    _onChunk?: unknown,
    _meta?: unknown,
    signal?: AbortSignal,
  ): Promise<LLMReply> {
    const step = this.script.shift() ?? { delayMs: 0, reply: reply({ content: "fim" }) };
    if (step === "hang") {
      return new Promise((_, reject) => {
        signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      });
    }
    await Bun.sleep(step.delayMs);
    return step.reply;
  }
}

async function orch(dir: string, llm: ScriptedLLM) {
  const o = new Orchestrator(await loadConfig(dir), { echo: false });
  o.llm = llm as never;
  o.rebuildRegistry();
  const events: Record<string, unknown>[] = [];
  o.log.subscribers.push((r) => events.push(r));
  return { o, events };
}

test("IDLE.2: LLM preso sem evento além do limite → halted_idle, classe env, idle_limit, report/state, retomável", async () => {
  const { o, events } = await orch(projeto(), new ScriptedLLM(["hang"]));
  const t0 = performance.now();
  const s = await o.run("faça X");
  expect(performance.now() - t0).toBeLessThan(10_000);
  expect(s.outcome).toBe("halted_idle");
  expect(s.failureClass).toBe("env");
  const idle = events.find((e) => e.kind === "idle_limit");
  expect(idle).toBeDefined();
  expect(Number(idle?.idleSeconds)).toBeGreaterThanOrEqual(IDLE);
  expect(Number(idle?.limitSeconds)).toBe(IDLE);
  expect(typeof idle?.lastEventKind).toBe("string");
  // o caminho do S1: o agente para como interrompido, sem `run_interrupted` do usuário
  expect(events.some((e) => e.kind === "interrupted")).toBe(true);
  expect(events.some((e) => e.kind === "run_interrupted")).toBe(false);
  const report = JSON.parse(readFileSync(join(s.runDir, "report.json"), "utf8"));
  expect(report.outcome).toBe("halted_idle");
  expect(report.failureClass).toBe("env");
  expect(existsSync(join(s.runDir, "state.json"))).toBe(true);
  expect(loadResumeState(s.runDir).state.phase).toBe("IMPLEMENT");
}, 20_000);

test.skipIf(!hasShell)(
  "IDLE.2: comando preso sem evento → halted_idle e o processo da tool morre",
  async () => {
    const dorme = sleepUnico(79);
    const { o } = await orch(
      projeto(),
      new ScriptedLLM([
        { delayMs: 0, reply: reply({ toolCalls: [tc("1", "run_command", { command: dorme })] }) },
      ]),
    );
    const s = await o.run("durma");
    expect(s.outcome).toBe("halted_idle");
    expect(await esperarSemProcesso(dorme)).toBe(true);
  },
  20_000,
);

test("IDLE.2/IDLE.3: eventos chegando além do limite ocioso (dentro do de parede) → o run segue", async () => {
  // 6 chamadas de 250 ms: 1,5 s de run, nunca 1 s sem evento.
  const steps: Step[] = [1, 2, 3, 4, 5].map((n) => ({ delayMs: 250, reply: escreve(n) }));
  steps.push({ delayMs: 250, reply: reply({ content: "pronto" }) });
  const { o, events } = await orch(projeto(), new ScriptedLLM(steps));
  const t0 = performance.now();
  const s = await o.run("escreva");
  expect(performance.now() - t0).toBeGreaterThan(IDLE * 1000);
  expect(s.outcome).toBe("completed");
  expect(events.some((e) => e.kind === "idle_limit")).toBe(false);
}, 20_000);

test("IDLE.3 (--agentic): filho delegado preso → halted_idle no run agêntico, classe env", async () => {
  const { o, events } = await orch(
    projeto(),
    new ScriptedLLM([
      {
        delayMs: 0,
        reply: reply({ toolCalls: [tc("1", "delegate", { agent: "worker", task: "t" })] }),
      },
      "hang", // o worker
    ]),
  );
  const s = await o.runAgentic("delegue");
  expect(s.outcome).toBe("halted_idle");
  expect(s.failureClass).toBe("env");
  expect(events.some((e) => e.kind === "idle_limit")).toBe(true);
  const report = JSON.parse(readFileSync(join(s.runDir, "report.json"), "utf8"));
  expect(report.outcome).toBe("halted_idle");
}, 20_000);

test("IDLE.3 (--agentic): gerente e filho delegado emitindo além do limite ocioso → o run segue", async () => {
  const steps: Step[] = [
    {
      delayMs: 250,
      reply: reply({ toolCalls: [tc("1", "delegate", { agent: "worker", task: "t" })] }),
    },
    ...[1, 2, 3].map((n) => ({ delayMs: 250, reply: escreve(n) })),
    { delayMs: 250, reply: reply({ content: "feito pelo worker" }) },
    { delayMs: 250, reply: reply({ content: "entreguei" }) },
  ];
  const { o, events } = await orch(projeto(), new ScriptedLLM(steps));
  const s = await o.runAgentic("delegue");
  expect(s.outcome).toBe("completed");
  expect(events.some((e) => e.kind === "idle_limit")).toBe(false);
}, 20_000);
