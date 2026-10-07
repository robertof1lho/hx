// SPEC-0013 Onda 3 — integração ponta a ponta das trilhas (Q16.2, Q17.2, Q17.3,
// Q20.1, Q20.2, Q20.3) passando pelo Orchestrator com LLM falso.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import type { LLMReply, Message } from "../../src/kernel/llm.ts";
import { AgentLoop } from "../../src/kernel/loop.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";
import { esperarProcesso, esperarSemProcesso, sleepUnico } from "../proc-util.ts";

// ADR-0027 / SPEC-0014 W6: process groups and pgrep are POSIX-only (the kill-the-group checks use them).
const hasShell =
  process.platform !== "win32" && Bun.which("sh") !== null && Bun.which("pgrep") !== null;

function projeto(o: { mainExtra?: string; budget?: string } = {}): string {
  const d = mkdtempSync(join(tmpdir(), "hx-onda3-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  const tools = "write_file, read_file, run_command";
  writeFileSync(
    join(d, ".ai", "agents", "main.md"),
    `---\nname: main\ndescription: d\ntools: ${tools}\n${o.mainExtra ?? ""}---\nprompt de main\n`,
  );
  writeFileSync(
    join(d, ".ai", "agents", "manager.md"),
    `---\nname: manager\ndescription: d\ntools: ${tools}\n---\nprompt de manager\n`,
  );
  writeFileSync(
    join(d, ".ai", "agents", "reviewer.md"),
    "---\nname: reviewer\ndescription: d\ntools: read_file\n---\nprompt de reviewer\n",
  );
  writeFileSync(
    join(d, "config.toml"),
    `[operations]\nbackend = "local"\n[models]\nmain = "fake/coder"\nreviewer = "fake/reviewer"\n[budget]\n${o.budget ?? "max_correction_loops = 1"}\n[tools]\nallow_commands = ["sleep", "test"]\n[validation]\nreview_enabled = true\n[[validation.gates]]\nname = "t"\ncmd = "test -f feito.txt"\n`,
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

class FakeLLM {
  defaultModel = "fake/coder";
  constructor(private script: LLMReply[]) {}
  async complete(_m: Message[], _t: unknown, _model: string | null) {
    return this.script.shift() ?? reply({ content: "fim do roteiro" });
  }
}

async function orch(dir: string, fake: FakeLLM): Promise<{ o: Orchestrator; events: string[] }> {
  const cfg = await loadConfig(dir);
  const o = new Orchestrator(cfg, { echo: false });
  o.llm = fake as never;
  o.rebuildRegistry();
  const events: string[] = [];
  o.log.subscribers.push((r) => events.push(String(r.kind)));
  return { o, events };
}

test("Q16.2 (e2e): repetição idêntica corta o agente e o run termina halted_no_progress", async () => {
  const dir = projeto();
  const same = () => reply({ toolCalls: [tc("x", "read_file", { path: "config.toml" })] });
  const { o, events } = await orch(dir, new FakeLLM(Array.from({ length: 12 }, same)));
  const s = await o.run("leia");
  expect(s.outcome).toBe("halted_no_progress");
  expect(events).toContain("repetition_limit");
}, 15_000);

test("Q17.2 (e2e): respostas truncadas não executam tools e o run termina halted_no_progress", async () => {
  const dir = projeto();
  const cut = () =>
    reply({
      finishReason: "length",
      toolCalls: [tc("t", "write_file", { path: "feito.txt", content: "x" })],
    });
  const { o, events } = await orch(dir, new FakeLLM(Array.from({ length: 6 }, cut)));
  const s = await o.run("escreva");
  expect(s.outcome).toBe("halted_no_progress");
  expect(events).toContain("tool_call_truncated");
  expect(existsSync(join(dir, "feito.txt"))).toBe(false);
}, 15_000);

test("Q17.3 (e2e): require_completion só conclui com complete_task", async () => {
  const dir = projeto({ mainExtra: "require_completion: true\n" });
  const fake = new FakeLLM([
    reply({ toolCalls: [tc("1", "write_file", { path: "feito.txt", content: "ok" })] }),
    reply({ content: "acho que terminei" }),
    reply({ toolCalls: [tc("2", "complete_task", { summary: "feito" })] }),
    reply({ content: "APROVADO\nok" }),
  ]);
  const { o, events } = await orch(dir, fake);
  const s = await o.run("crie feito.txt");
  expect(events).toContain("completion_nudge");
  expect(s.outcome).toBe("completed");
}, 15_000);

test.skipIf(!hasShell)(
  "Q20.2 (e2e): prazo do run estoura durante a tool → outcome time_limit, classe budget",
  async () => {
    const dir = projeto({ budget: "max_correction_loops = 1\nmax_wall_seconds = 2" });
    const fake = new FakeLLM([
      reply({ toolCalls: [tc("1", "run_command", { command: "sleep 30" })] }),
    ]);
    const { o, events } = await orch(dir, fake);
    const t0 = performance.now();
    const s = await o.run("durma");
    expect(performance.now() - t0).toBeLessThan(8000);
    expect(s.outcome).toBe("time_limit");
    expect(s.failureClass).toBe("budget");
    expect(events).toContain("time_limit");
  },
  15_000,
);

test.skipIf(!hasShell)(
  "Q20.1 (e2e): Ctrl+C na sessão interativa mata o processo filho da tool",
  async () => {
    const dir = projeto();
    const dorme = sleepUnico(63); // argv único: sem colisão com outras execuções da suíte
    const fake = new FakeLLM([
      reply({ toolCalls: [tc("1", "run_command", { command: dorme })] }),
      reply({ content: "parei" }),
    ]);
    const { o, events } = await orch(dir, fake);
    const { session, unsubscribe } = o.openSession();
    const envio = session.send("durma");
    // Ctrl+C só com o filho de pé (sem depender de um setTimeout fixo sob carga)
    expect(await esperarProcesso(dorme)).toBe(true);
    const t0 = performance.now();
    session.cancel.abort();
    await envio;
    unsubscribe();
    expect(performance.now() - t0).toBeLessThan(3000);
    expect(events).toContain("tool_aborted");
    expect(await esperarSemProcesso(dorme)).toBe(true);
  },
  20_000,
);

test("Q20.3 (e2e): delegate e spawn_team do orquestrador passam o prazo restante ao filho", async () => {
  const dir = projeto();
  const { o } = await orch(dir, new FakeLLM([]));
  const deadlines: (number | undefined)[] = [];
  const orig = o.runnerFor.bind(o);
  o.runnerFor = (p, d, opts = {}) => {
    const r = orig(p, d, opts);
    if ((d ?? 0) > 0 && r instanceof AgentLoop) deadlines.push(r.deadline);
    return r;
  };
  const deadline = Date.now() + 60_000;
  await o.registry.call("delegate", { agent: "reviewer", task: "x" }, { deadline });
  await o.registry.call(
    "spawn_team",
    { assignments: JSON.stringify([{ agent: "reviewer", task: "y" }]) },
    { deadline },
  );
  expect(deadlines.length).toBeGreaterThanOrEqual(2);
  for (const d of deadlines) expect(d).toBe(deadline);
}, 15_000);
