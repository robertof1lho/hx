// Nome do run na partida: derivado sem config e sem LLM (N1); com `[naming] model`, o título do
// modelo, e qualquer falha volta ao derivado sem segurar o run (N2). Cliente falso, nunca a rede.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { globalConfigDir, loadConfig } from "../../src/config/index.ts";
import { Spend } from "../../src/kernel/budget.ts";
import { EventLog } from "../../src/kernel/events.ts";
import type { LLMReply, Message, TraceContext } from "../../src/kernel/llm.ts";
import { readRunIndex } from "../../src/observability/run-index.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";
import {
  NAMER_AGENT,
  cleanModelTitle,
  modelRunName,
  namingMessages,
} from "../../src/orchestrator/run-naming.ts";

const TASK = "Implement the task in .ai/tasks/t73-testes-visuais.md (read it in full first).";

function projeto(naming = ""): string {
  const d = mkdtempSync(join(tmpdir(), "hx-naming-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  writeFileSync(
    join(d, ".ai", "agents", "manager.md"),
    "---\nname: manager\ndescription: gerente\ntools: read_file\n---\nvocê é o gerente\n",
  );
  writeFileSync(
    join(d, "config.toml"),
    `[operations]\nbackend = "local"\n[models]\nmain = "fake/m"\n[budget_agentic]\nmax_llm_calls = 5\n${naming}`,
  );
  return d;
}

const reply = (o: Partial<LLMReply>): LLMReply => ({
  content: null,
  toolCalls: [],
  raw: null,
  usage: { inputTokens: 10, outputTokens: 2, costUsd: 0 },
  provider: null,
  ...o,
});

type Namer = (signal?: AbortSignal) => Promise<LLMReply>;

/** Gerente responde na hora; o `namer` segue o roteiro do teste. Guarda as chamadas. */
function fakeLlm(namer: Namer) {
  const calls: { agent: string; model: string | null | undefined }[] = [];
  return {
    calls,
    llm: {
      defaultModel: "fake/m",
      async complete(
        _m: Message[],
        _t?: unknown,
        model?: string | null,
        _c?: unknown,
        trace?: TraceContext,
        signal?: AbortSignal,
      ): Promise<LLMReply> {
        calls.push({ agent: trace?.agent ?? "", model });
        if (trace?.agent === NAMER_AGENT) return namer(signal);
        return reply({ content: "entreguei" });
      },
    },
  };
}

/** O gerente só responde depois do nome, para o teste não depender da ordem das promessas. */
function nameFirst(orch: Orchestrator, fake: ReturnType<typeof fakeLlm>): void {
  const inner = fake.llm.complete.bind(fake.llm);
  fake.llm.complete = async (...args: Parameters<typeof inner>) => {
    if (args[4]?.agent !== NAMER_AGENT) await orch.namingSettled();
    return inner(...args);
  };
}

function events(runDir: string): Record<string, unknown>[] {
  return readFileSync(join(runDir, "events.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

test("N1: com [naming] enabled = false, o run ganha o nome derivado da tarefa, sem chamada de LLM extra", async () => {
  const orch = await Orchestrator.create(await loadConfig(projeto("[naming]\nenabled = false\n")), {
    echo: false,
  });
  const fake = fakeLlm(async () => {
    throw new Error("o namer não deveria ser chamado");
  });
  orch.llm = fake.llm as never;
  orch.rebuildRegistry();
  const s = await orch.runAgentic(TASK);
  expect(fake.calls.map((c) => c.agent)).toEqual(["manager"]);
  expect(s).toMatchObject({ name: "t73 testes visuais", nameSource: "task-file" });
  const report = JSON.parse(readFileSync(join(s.runDir, "report.json"), "utf8"));
  expect(report).toMatchObject({ name: "t73 testes visuais", nameSource: "task-file" });
  const named = events(s.runDir).filter((e) => e.kind === "run_named");
  expect(named).toMatchObject([{ name: "t73 testes visuais", source: "task-file" }]);
  const entry = readRunIndex(globalConfigDir()).find((r) => r.runId === s.runId);
  expect(entry).toMatchObject({ name: "t73 testes visuais", nameSource: "task-file" });
});

test("N2: com [naming] model, o título vem do modelo, com custo no spend e llm_call do namer", async () => {
  const cfg = await loadConfig(projeto('[naming]\nmodel = "fake/haiku"\n'));
  expect(cfg.naming.model).toBe("fake/haiku");
  const orch = await Orchestrator.create(cfg, { echo: false });
  const fake = fakeLlm(async () =>
    reply({
      content: '"Testes visuais do app."\n',
      usage: { inputTokens: 100, outputTokens: 6, costUsd: 0.0002 },
    }),
  );
  nameFirst(orch, fake);
  orch.llm = fake.llm as never;
  orch.rebuildRegistry();
  const s = await orch.runAgentic(TASK);
  expect(fake.calls.find((c) => c.agent === NAMER_AGENT)?.model).toBe("fake/haiku");
  expect(s).toMatchObject({ name: "Testes visuais do app", nameSource: "llm" });
  const ev = events(s.runDir);
  expect(ev.filter((e) => e.kind === "run_named").map((e) => e.source)).toEqual([
    "task-file",
    "llm",
  ]);
  expect(ev.find((e) => e.kind === "llm_call" && e.agent === NAMER_AGENT)).toMatchObject({
    model: "fake/haiku",
    inTokens: 100,
    outTokens: 6,
  });
  expect(s.spend.inputTokens).toBe(110);
  const entry = readRunIndex(globalConfigDir()).find((r) => r.runId === s.runId);
  expect(entry).toMatchObject({ name: "Testes visuais do app", nameSource: "llm" });
});

test("N2: erro do modelo de nome cai no derivado em silêncio e o run conclui", async () => {
  const orch = await Orchestrator.create(
    await loadConfig(projeto('[naming]\nmodel = "fake/haiku"\n')),
    { echo: false },
  );
  const fake = fakeLlm(async () => {
    throw new Error("HTTP 503 do proxy");
  });
  nameFirst(orch, fake);
  orch.llm = fake.llm as never;
  orch.rebuildRegistry();
  const s = await orch.runAgentic(TASK);
  await orch.namingSettled();
  expect(s.outcome).toBe("completed");
  expect(s).toMatchObject({ name: "t73 testes visuais", nameSource: "task-file" });
  const ev = events(s.runDir);
  expect(ev.filter((e) => e.kind === "run_named").length).toBe(1);
  expect(ev.some((e) => e.kind === "run_naming_fallback" && e.reason === "HTTP 503 do proxy")).toBe(
    true,
  );
});

test("N2: modelo de nome que nunca responde não segura o run; o fim cancela a chamada", async () => {
  const orch = await Orchestrator.create(
    await loadConfig(projeto('[naming]\nmodel = "fake/haiku"\n')),
    { echo: false },
  );
  let cancelled = false;
  const fake = fakeLlm(
    (signal) =>
      new Promise<LLMReply>(() => {
        signal?.addEventListener("abort", () => {
          cancelled = true;
        });
      }),
  );
  orch.llm = fake.llm as never;
  orch.rebuildRegistry();
  const t0 = Date.now();
  const s = await orch.runAgentic(TASK);
  expect(Date.now() - t0).toBeLessThan(5000);
  await orch.namingSettled();
  expect(cancelled).toBe(true);
  expect(s).toMatchObject({ name: "t73 testes visuais", nameSource: "task-file" });
  const ev = events(s.runDir);
  const end = ev.findIndex((e) => e.kind === "agentic_run_end");
  expect(ev.slice(end + 1).filter((e) => String(e.kind).startsWith("run_nam"))).toEqual([]);
});

test("modelRunName: prazo estourado devolve timeout e registra llm_error do namer", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hx-namer-"));
  const log = new EventLog(dir, { echo: false });
  const spend = new Spend();
  const r = await modelRunName(TASK, {
    llm: { complete: () => new Promise<LLMReply>(() => {}) },
    log,
    spend,
    model: "fake/haiku",
    timeoutMs: 20,
  });
  expect(r).toEqual({ ok: false, reason: "timeout" });
  const ev = events(dir);
  expect(ev.map((e) => e.kind)).toEqual(["llm_start", "llm_error"]);
  expect(ev[1]).toMatchObject({ agent: NAMER_AGENT, message: "timeout" });
  expect(spend.toJSON().inputTokens).toBe(0);
});

test("modelRunName: resposta vazia é falha; o prompt é inglês e leva a tarefa como dado", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hx-namer-"));
  const r = await modelRunName(TASK, {
    llm: { complete: async () => reply({ content: "  \n" }) },
    log: new EventLog(dir, { echo: false }),
    spend: new Spend(),
    model: "fake/haiku",
  });
  expect(r).toEqual({ ok: false, reason: "empty" });
  const [system, user] = namingMessages(TASK);
  expect(String(system?.content)).toContain("at most 6 words and 40 characters");
  expect(String(system?.content)).toContain("language the task is written in");
  expect(String(user?.content)).toBe(`<task>\n${TASK}\n</task>`);
});

test("cleanModelTitle: uma linha, sem aspas, prefixo nem ponto final", () => {
  expect(cleanModelTitle('"Fix login with spaces."')).toBe("Fix login with spaces");
  expect(cleanModelTitle("Title: **Corrigir parser TOML**\nexplicação")).toBe(
    "Corrigir parser TOML",
  );
  expect(cleanModelTitle("\n\n")).toBeNull();
  expect([...(cleanModelTitle("palavra ".repeat(20)) ?? "")].length).toBeLessThanOrEqual(48);
});

test("N3: no workflow, state.json, report.json e run_end levam o nome", async () => {
  const d = mkdtempSync(join(tmpdir(), "hx-naming-wf-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  writeFileSync(
    join(d, ".ai", "agents", "main.md"),
    "---\nname: main\ndescription: d\ntools: read_file\n---\nprompt\n",
  );
  writeFileSync(
    join(d, "config.toml"),
    '[operations]\nbackend = "local"\n[models]\nmain = "fake/m"\n[validation]\nreview_enabled = false\n[[validation.gates]]\nname = "ok"\ncmd = "true"\n',
  );
  Bun.spawnSync(["git", "init", "-q"], { cwd: d });
  const orch = new Orchestrator(await loadConfig(d), { echo: false });
  orch.llm = fakeLlm(async () => reply({})).llm as never;
  orch.rebuildRegistry();
  const s = await orch.run("## Goal\nThe parser accepts quoted keys. Then more.\n\n## Scope\n- x");
  const want = { name: "The parser accepts quoted keys", nameSource: "goal" };
  expect(s).toMatchObject(want);
  expect(JSON.parse(readFileSync(join(s.runDir, "state.json"), "utf8"))).toMatchObject(want);
  expect(JSON.parse(readFileSync(join(s.runDir, "report.json"), "utf8"))).toMatchObject(want);
  expect(events(s.runDir).find((e) => e.kind === "run_end")).toMatchObject(want);
});

test("N1b: [naming] enabled = false desliga mesmo com model", async () => {
  const cfg = await loadConfig(projeto('[naming]\nmodel = "fake/haiku"\nenabled = false\n'));
  expect(cfg.naming.model).toBeUndefined();
});

test("N1c: hx setup/init grava [naming] model com o main, sem trocar um já escolhido", async () => {
  const { applyProviderToConfig } = await import("../../src/cli-commands/init.ts");
  const novo = applyProviderToConfig('[models]\nmain = "x"\n', { model: "claude-opus-5-5" });
  expect(Bun.TOML.parse(novo)).toMatchObject({ naming: { model: "claude-opus-5-5" } });
  const mantido = applyProviderToConfig('[naming]\nmodel = "claude-haiku-4-5"\n', {
    model: "gpt-5.5",
  });
  expect(Bun.TOML.parse(mantido)).toMatchObject({ naming: { model: "claude-haiku-4-5" } });
});
