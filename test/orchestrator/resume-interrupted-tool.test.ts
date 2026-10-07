// SPEC-0015 R1 (D11): retomada que avisa a chamada de ferramenta interrompida.
import { expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import { LLMError, type LLMReply, type Message } from "../../src/kernel/llm.ts";
import { SNAPSHOT_DIR, listCheckpoints } from "../../src/kernel/snapshot.ts";
import { interruptedToolCall, interruptedToolNote } from "../../src/orchestrator/handoff.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";

const ev = (kind: string, fields: Record<string, unknown> = {}) =>
  JSON.stringify({ ts: 1, runId: "r", seq: 1, kind, ...fields });
const llmCall = (agent: string, calls: { name: string; arguments: string }[]) =>
  ev("llm_call", {
    agent,
    toolCalls: calls.map((c) => c.name),
    toolCallDetails: calls.map((c, i) => ({ id: String(i), ...c })),
  });
const toolCall = (agent: string, tool: string) => ev("tool_call", { agent, tool, result: "ok" });
const jsonl = (...lines: string[]) => `${lines.join("\n")}\n`;

test("R1: llm_call com tool_call sem resultado é a chamada interrompida", () => {
  const log = jsonl(
    ev("run_start"),
    llmCall("main", [{ name: "read_file", arguments: '{"path":"a.ts"}' }]),
    toolCall("main", "read_file"),
    llmCall("main", [
      { name: "write_file", arguments: '{"path":"b.ts","content":"x"}' },
      { name: "run_command", arguments: '{"cmd":"bun test"}' },
    ]),
    toolCall("main", "write_file"),
  );
  expect(interruptedToolCall(log)).toEqual({
    agent: "main",
    tool: "run_command",
    args: '{"cmd":"bun test"}',
  });
});

test("R1: run parado entre chamadas não tem chamada interrompida", () => {
  const done = jsonl(
    llmCall("main", [{ name: "write_file", arguments: "{}" }]),
    toolCall("main", "write_file"),
    ev("llm_error", { agent: "main" }),
  );
  expect(interruptedToolCall(done)).toBeNull();
  // turno sem ferramenta, fim de agente, truncamento e fim de fase também não deixam pendência
  expect(interruptedToolCall(jsonl(llmCall("main", [])))).toBeNull();
  expect(
    interruptedToolCall(
      jsonl(
        llmCall("main", [{ name: "x", arguments: "{}" }]),
        ev("tool_call_truncated", { agent: "main" }),
      ),
    ),
  ).toBeNull();
  expect(
    interruptedToolCall(jsonl(llmCall("main", [{ name: "x", arguments: "{}" }]), ev("phase_done"))),
  ).toBeNull();
  expect(interruptedToolCall("")).toBeNull();
});

test("R1: tool_aborted não consome; subagente mais recente vence; linha cortada é ignorada; args com teto", () => {
  const big = JSON.stringify({ content: "y".repeat(2000) });
  const log = jsonl(
    llmCall("main", [{ name: "delegate", arguments: '{"agent":"explorer"}' }]),
    llmCall("explorer", [{ name: "write_file", arguments: big }]),
    ev("tool_aborted", { agent: "explorer", tool: "write_file" }),
    '{"kind":"llm_ca', // queda no meio da escrita
  );
  const call = interruptedToolCall(log);
  expect(call?.agent).toBe("explorer");
  expect(call?.tool).toBe("write_file");
  expect(call?.args.length).toBeLessThanOrEqual(301);
  const note = interruptedToolNote({ agent: "main", tool: "run_command", args: '{"cmd":"x"}' });
  expect(note).toContain("## Interrupted tool call");
  expect(note).toContain("- tool: run_command");
  expect(note).toContain("before repeating");
});

// ---------- pelo Orchestrator.resume (LLM falso) ----------

function projeto(): string {
  const d = mkdtempSync(join(tmpdir(), "hx-resume-tool-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  writeFileSync(
    join(d, ".ai", "agents", "main.md"),
    "---\nname: main\ndescription: d\ntools: write_file, read_file\n---\nprompt de main\n",
  );
  writeFileSync(
    join(d, ".ai", "agents", "reviewer.md"),
    "---\nname: reviewer\ndescription: d\ntools: read_file\n---\nprompt de reviewer\n",
  );
  writeFileSync(
    join(d, "config.toml"),
    '[operations]\nbackend = "local"\n[models]\nmain = "fake/coder"\nreviewer = "fake/reviewer"\n[validation]\nreview_enabled = true\n[[validation.gates]]\nname = "testes"\ncmd = "test -f feito.txt"\n',
  );
  return d;
}

const reply = (o: Partial<LLMReply>): LLMReply => ({
  content: null,
  toolCalls: [],
  raw: null,
  usage: { inputTokens: 100, outputTokens: 20, costUsd: 0.001 },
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
  prompts: string[] = [];
  constructor(private script: (LLMReply | "llm_error")[]) {}
  async complete(messages: Message[], _t: unknown, _model: string | null) {
    this.prompts.push(
      messages.map((m) => (typeof m.content === "string" ? m.content : "")).join("\n"),
    );
    const step = this.script.shift();
    if (step === undefined) throw new Error("roteiro do LLM falso esgotado");
    if (step === "llm_error") throw new LLMError("503 do proxy", 503);
    return step;
  }
}

async function orchWith(dir: string, fake: FakeLLM): Promise<Orchestrator> {
  const orch = new Orchestrator(await loadConfig(dir), { echo: false });
  orch.llm = fake as never;
  orch.rebuildRegistry();
  return orch;
}

const finishing = () =>
  new FakeLLM([
    reply({ toolCalls: [tc("9", "write_file", { path: "feito.txt", content: "ok" })] }),
    reply({ content: "implementei" }),
    reply({ content: "APPROVED\nok" }),
  ]);

test("R1-e2e: run caído no meio de write_file retoma com o aviso no <handoff>", async () => {
  const dir = projeto();
  // run de origem: escreve um arquivo (chamada completa) e cai na chamada seguinte do LLM
  const s1 = await (
    await orchWith(
      dir,
      new FakeLLM([
        reply({ toolCalls: [tc("1", "write_file", { path: "parcial.txt", content: "p" })] }),
        "llm_error",
      ]),
    )
  ).run("crie feito.txt");
  expect(s1.outcome).toBe("halted_llm_error");
  // fixture: o processo morreu durante a 2ª ferramenta (llm_call gravado, tool_call nunca)
  appendFileSync(
    join(s1.runDir, "events.jsonl"),
    `${llmCall("main", [{ name: "write_file", arguments: '{"path":"feito.txt","content":"meio"}' }])}\n`,
  );
  const fake = finishing();
  const s2 = await (await orchWith(dir, fake)).resume(s1.runId);
  expect(s2.outcome).toBe("completed");
  const first = fake.prompts[0] ?? "";
  const handoff = first.slice(first.indexOf("<handoff>"), first.indexOf("</handoff>"));
  expect(handoff).toContain(`Resuming run ${s1.runId}`);
  expect(handoff).toContain("## Interrupted tool call");
  expect(handoff).toContain("- tool: write_file (agent main)");
  expect(handoff).toContain('"path":"feito.txt"');
  expect(handoff).toContain("before repeating");
  // só no 1º agente da retomada: o revisor não recebe o aviso
  expect(fake.prompts[2]).not.toContain("## Interrupted tool call");
}, 20_000);

test("R1-e2e: run caído entre chamadas retoma sem o aviso", async () => {
  const dir = projeto();
  const s1 = await (
    await orchWith(
      dir,
      new FakeLLM([
        reply({ toolCalls: [tc("1", "write_file", { path: "parcial.txt", content: "p" })] }),
        "llm_error",
      ]),
    )
  ).run("crie feito.txt");
  expect(s1.outcome).toBe("halted_llm_error");
  const fake = finishing();
  const s2 = await (await orchWith(dir, fake)).resume(s1.runId);
  expect(s2.outcome).toBe("completed");
  expect(fake.prompts[0]).toContain(`Resuming run ${s1.runId}`);
  expect(fake.prompts[0]).not.toContain("Interrupted tool call");
}, 20_000);

test("C1-e2e: o Orchestrator grava um checkpoint por fase concluída (assinante do phase_done)", async () => {
  const dir = projeto();
  const s = await (await orchWith(dir, finishing())).run("crie feito.txt");
  expect(s.outcome).toBe("completed");
  const cps = listCheckpoints(dir, join(s.runDir, SNAPSHOT_DIR));
  expect(cps.length).toBeGreaterThanOrEqual(2);
  expect(cps.map((c) => c.n)).toEqual(cps.map((_, i) => i + 1));
  expect(cps[0]?.phase).toBe("IMPLEMENT");
  expect(cps[0]?.changed).toBe(1); // feito.txt
  const events = readFileSync(join(s.runDir, "events.jsonl"), "utf8");
  expect(events).toContain('"kind":"checkpoint"');
  expect(events).not.toContain("checkpoint_failed");
}, 20_000);
