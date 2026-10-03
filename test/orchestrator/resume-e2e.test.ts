// SPEC-0013 Q24 (auditoria ondas 1-5, achado Q24): `hx resume` pelo Orchestrator real com LLM
// falso e pelo CLI. Os testes de `test/workflows/resume.test.ts` usam workflow sintético; aqui o
// workflow é o `implement` de verdade, interrompido em IMPLEMENT e em CORRECT.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config.ts";
import { LLMError, type LLMReply, type Message } from "../../src/kernel/llm.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";

const CLI = join(import.meta.dir, "..", "..", "src", "cli.ts");
const BUN = process.execPath;

function projeto(o: { mainMaxIter?: number; llmUrl?: string } = {}): string {
  const d = mkdtempSync(join(tmpdir(), "hx-resume-e2e-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  const mainExtra = o.mainMaxIter ? `max_iterations: ${o.mainMaxIter}\n` : "";
  writeFileSync(
    join(d, ".ai", "agents", "main.md"),
    `---\nname: main\ndescription: d\ntools: write_file, read_file\n${mainExtra}---\nprompt de main\n`,
  );
  writeFileSync(
    join(d, ".ai", "agents", "reviewer.md"),
    "---\nname: reviewer\ndescription: d\ntools: read_file\n---\nprompt de reviewer\n",
  );
  const llm = o.llmUrl ? `[llm]\nbase_url = "${o.llmUrl}"\napi_key_env = "HX_FAKE_KEY"\n` : "";
  writeFileSync(
    join(d, "config.toml"),
    `${llm}[operations]\nbackend = "local"\n[models]\nmain = "fake/coder"\nreviewer = "fake/reviewer"\n[budget]\nmax_correction_loops = 2\n[validation]\nreview_enabled = true\n[[validation.gates]]\nname = "testes"\ncmd = "test -f feito.txt"\n`,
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

type Step = LLMReply | "llm_error";

/** Roteiro sequencial; `"llm_error"` lança `LLMError` (proxy fora) naquela chamada. */
class FakeLLM {
  defaultModel = "fake/coder";
  prompts: string[] = [];
  constructor(private script: Step[]) {}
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
  const cfg = await loadConfig(dir);
  const orch = new Orchestrator(cfg, { echo: false });
  orch.llm = fake as never;
  orch.rebuildRegistry();
  return orch;
}

function stateOf(runDir: string): { phase: string; history: { phase: string }[] } {
  return JSON.parse(readFileSync(join(runDir, "state.json"), "utf8"));
}
function reportOf(runDir: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(runDir, "report.json"), "utf8"));
}

/** Run interrompido por `LLMError` no CORRECT: IMPLEMENT erra o arquivo, o portão falha. */
async function interruptedInCorrect(dir: string) {
  const fake = new FakeLLM([
    reply({ toolCalls: [tc("1", "write_file", { path: "errado.txt", content: "x" })] }),
    reply({ content: "implementei" }),
    "llm_error", // 1ª chamada do CORRECT
  ]);
  const orch = await orchWith(dir, fake);
  const s = await orch.run("crie feito.txt");
  return s;
}

test("Q24-e2e: interrompido em IMPLEMENT (halted_llm_error) retoma em IMPLEMENT e conclui", async () => {
  const dir = projeto();
  const first = await orchWith(dir, new FakeLLM(["llm_error"]));
  const s1 = await first.run("crie feito.txt");
  expect(s1.outcome).toBe("halted_llm_error");
  expect(stateOf(s1.runDir).phase).toBe("IMPLEMENT");

  const fake = new FakeLLM([
    reply({ toolCalls: [tc("1", "write_file", { path: "feito.txt", content: "ok" })] }),
    reply({ content: "implementei" }),
    reply({ content: "APROVADO\nok" }),
  ]);
  const s2 = await (await orchWith(dir, fake)).resume(s1.runId);
  expect(s2.outcome).toBe("completed");
  expect(s2.resumedFrom).toBe(s1.runId);
  expect(fake.prompts[0]).toContain(`Retomada do run ${s1.runId}`);
  expect(fake.prompts[0]).toContain("fase IMPLEMENT");
}, 20_000);

test("Q24-e2e: interrompido em CORRECT retoma em CORRECT com o feedback do portão (sem TypeError)", async () => {
  const dir = projeto();
  const s1 = await interruptedInCorrect(dir);
  expect(s1.outcome).toBe("halted_llm_error");
  expect(stateOf(s1.runDir).phase).toBe("CORRECT");

  const fake = new FakeLLM([
    reply({ toolCalls: [tc("2", "write_file", { path: "feito.txt", content: "ok" })] }),
    reply({ content: "corrigido" }),
    reply({ content: "APROVADO\nok" }),
  ]);
  const s2 = await (await orchWith(dir, fake)).resume(s1.runId);
  expect(s2.outcome).toBe("completed");
  // o CORRECT retomado recebe o feedback renderizado do portão que falhou no run de origem
  expect(fake.prompts[0]).toContain("O portão 'testes' falhou");
  expect(fake.prompts[0]).toContain(`Retomada do run ${s1.runId}`);
  expect(existsSync(join(dir, "feito.txt"))).toBe(true);
}, 20_000);

test("Q24-e2e: resume que para de novo antes do VALIDATE ainda grava o resumo da validação", async () => {
  const dir = projeto();
  const s1 = await interruptedInCorrect(dir);
  // o run retomado cai de novo no CORRECT: o summary lê state.data.validation do run de origem
  const s2 = await (await orchWith(dir, new FakeLLM(["llm_error"]))).resume(s1.runId);
  expect(s2.outcome).toBe("halted_llm_error");
  expect(s2.validation).toBe("testes=FALHOU");
}, 20_000);

test("Q24-e2e: halted_no_progress em IMPLEMENT é retomável e recomeça IMPLEMENT", async () => {
  const dir = projeto({ mainMaxIter: 2 });
  const leitura = (id: string) =>
    reply({ toolCalls: [tc(id, "read_file", { path: "config.toml" })] });
  const s1 = await (await orchWith(dir, new FakeLLM([leitura("1"), leitura("2")]))).run(
    "crie feito.txt",
  );
  expect(s1.outcome).toBe("halted_no_progress");

  const fake = new FakeLLM([
    reply({ toolCalls: [tc("3", "write_file", { path: "feito.txt", content: "ok" })] }),
    reply({ content: "implementei" }),
    reply({ content: "APROVADO\nok" }),
  ]);
  const s2 = await (await orchWith(dir, fake)).resume(s1.runId);
  expect(s2.outcome).toBe("completed");
  expect(fake.prompts[0]).toContain("fase IMPLEMENT");
}, 20_000);

test("Q24-e2e: run concluído recusa resume com mensagem clara", async () => {
  const dir = projeto();
  const fake = new FakeLLM([
    reply({ toolCalls: [tc("1", "write_file", { path: "feito.txt", content: "ok" })] }),
    reply({ content: "implementei" }),
    reply({ content: "APROVADO\nok" }),
  ]);
  const s1 = await (await orchWith(dir, fake)).run("crie feito.txt");
  expect(s1.outcome).toBe("completed");
  expect(reportOf(s1.runDir).outcome).toBe("completed");
  const again = await orchWith(dir, new FakeLLM([]));
  await expect(again.resume(s1.runId)).rejects.toThrow(/já concluído.*completed/);
}, 20_000);

// ---------- CLI: hx resume <runId> ----------

const servers: Array<{ stop(force?: boolean): void }> = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.stop(true);
});

/** Proxy OpenAI-compatível falso: `/models` responde 200; `/chat/completions` segue o roteiro. */
function fakeProxy(script: object[]): string {
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname;
      if (path.endsWith("/models")) return Response.json({ data: [] });
      const message = script.shift() ?? { role: "assistant", content: "fim do roteiro" };
      return Response.json({
        model: "fake/coder",
        choices: [
          {
            finish_reason: "tool_calls" in message ? "tool_calls" : "stop",
            message: { role: "assistant", content: null, ...message },
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      });
    },
  });
  servers.push(server);
  return `http://127.0.0.1:${server.port}/v1`;
}

async function cli(dir: string, args: string[]) {
  const proc = Bun.spawn([BUN, "run", CLI, ...args, "--root", dir], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, HX_HOME: join(dir, ".hx-home"), HX_FAKE_KEY: "chave-falsa" },
  });
  const [code, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { code, stdout, stderr };
}

test("Q24-cli: hx resume <runId> retoma um run interrompido em CORRECT e sai 0", async () => {
  const url = fakeProxy([
    {
      tool_calls: [
        {
          id: "c1",
          type: "function",
          function: {
            name: "write_file",
            arguments: JSON.stringify({ path: "feito.txt", content: "ok" }),
          },
        },
      ],
    },
    { content: "corrigido" },
    { content: "APROVADO\nok" },
  ]);
  const dir = projeto({ llmUrl: url });
  const s1 = await interruptedInCorrect(dir);
  expect(s1.outcome).toBe("halted_llm_error");

  const r = await cli(dir, ["resume", s1.runId]);
  expect(r.stderr).not.toContain("TypeError");
  expect(r.code).toBe(0);
  const summary = JSON.parse(r.stdout.slice(r.stdout.indexOf("\n{") + 1));
  expect(summary.outcome).toBe("completed");
  expect(summary.resumedFrom).toBe(s1.runId);
}, 30_000);

test("Q24-cli: hx resume de run inexistente e de run concluído sai 1 com mensagem", async () => {
  const dir = projeto();
  const missing = await cli(dir, ["resume", "nao-existe"]);
  expect(missing.code).toBe(1);
  expect(missing.stderr).toContain("run sem state.json");

  const fake = new FakeLLM([
    reply({ toolCalls: [tc("1", "write_file", { path: "feito.txt", content: "ok" })] }),
    reply({ content: "implementei" }),
    reply({ content: "APROVADO\nok" }),
  ]);
  const s1 = await (await orchWith(dir, fake)).run("crie feito.txt");
  const done = await cli(dir, ["resume", s1.runId]);
  expect(done.code).toBe(1);
  expect(done.stderr).toContain("já concluído");
}, 30_000);

test("R7.1: resume recusa runId com travessia (`../../fora`, `..`) sem ler fora de .ai/runs", async () => {
  const dir = projeto();
  // state.json plantado fora de .ai/runs: se fosse lido, o erro seria "já concluído"
  mkdirSync(join(dir, "fora"), { recursive: true });
  writeFileSync(
    join(dir, "fora", "state.json"),
    JSON.stringify({ runId: "fora", phase: "DONE", data: {}, history: [] }),
  );
  for (const id of ["../../fora", "..", ".", "a/b", ""]) {
    const orch = await orchWith(dir, new FakeLLM([]));
    await expect(orch.resume(id)).rejects.toThrow(/runId inválido/);
  }
  const r = await cli(dir, ["resume", "../../fora"]);
  expect(r.code).toBe(1);
  expect(r.stderr).toContain("runId inválido");
  expect(r.stderr).not.toContain("já concluído");
}, 30_000);

// ---------- Trilha S4: fases sem duplicata e origem (raiz/HEAD) conferida ----------

function eventsOf(runDir: string): Record<string, unknown>[] {
  return readFileSync(join(runDir, "events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

function git(root: string, ...args: string[]): string {
  const r = Bun.spawnSync([
    "git",
    "-C",
    root,
    "-c",
    "user.email=t@t",
    "-c",
    "user.name=t",
    ...args,
  ]);
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString().trim();
}

function projetoGit(o: { llmUrl?: string } = {}): string {
  const dir = projeto(o);
  writeFileSync(join(dir, ".gitignore"), ".ai/runs/\n.hx-home/\n");
  git(dir, "init", "-q");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  return dir;
}

/** Run interrompido (SIGINT, trilha R8) no meio do IMPLEMENT pelo Orchestrator real. */
async function interruptedInImplement(dir: string) {
  const fake = new FakeLLM([
    reply({ toolCalls: [tc("1", "write_file", { path: "parcial.txt", content: "x" })] }),
  ]);
  const orch = await orchWith(dir, fake);
  const complete = fake.complete.bind(fake);
  fake.complete = async (...args) => {
    orch.interrupt("SIGINT");
    return complete(...args);
  };
  const s = await orch.run("crie feito.txt");
  expect(s.outcome).toBe("halted_user");
  return s;
}

const concluiResume = () =>
  new FakeLLM([
    reply({ toolCalls: [tc("2", "write_file", { path: "feito.txt", content: "ok" })] }),
    reply({ content: "implementei" }),
    reply({ content: "APROVADO\nok" }),
  ]);

test("S4.2-e2e: interrupção em IMPLEMENT + resume → phases sem duplicata; report mostra resumedFrom", async () => {
  const dir = projetoGit();
  const s1 = await interruptedInImplement(dir);
  const s2 = await (await orchWith(dir, concluiResume())).resume(s1.runId);
  expect(s2.outcome).toBe("completed");
  const end = eventsOf(s2.runDir).find((e) => e.kind === "workflow_end");
  expect(end?.phases).toEqual(["IMPLEMENT", "VALIDATE", "REVIEW"]);
  const report = reportOf(s2.runDir);
  expect(report.phases).toEqual(["IMPLEMENT", "VALIDATE", "REVIEW"]);
  expect(report.resumedFrom).toBe(s1.runId);
  const history = (stateOf(s2.runDir) as { history: Record<string, unknown>[] }).history;
  expect(history[0]).toEqual({
    phase: "IMPLEMENT",
    ok: false,
    reason: "halted_user",
    resumedFrom: s1.runId,
  });
}, 20_000);

test("S4.1-e2e: HEAD avançado fora do run → resume recusado; com force segue (resume_head_mismatch)", async () => {
  const dir = projetoGit();
  const s1 = await interruptedInImplement(dir);
  git(dir, "commit", "-q", "--allow-empty", "-m", "fora do run");
  const refused = await orchWith(dir, new FakeLLM([]));
  await expect(refused.resume(s1.runId)).rejects.toThrow(/HEAD mudou.*--force/s);
  const s2 = await (await orchWith(dir, concluiResume())).resume(s1.runId, { force: true });
  expect(s2.outcome).toBe("completed");
  expect(eventsOf(s2.runDir).map((e) => e.kind)).toContain("resume_head_mismatch");
}, 20_000);

test("S4.1-cli: hx resume recusa HEAD avançado (exit 1) e aceita --force", async () => {
  const url = fakeProxy([
    {
      tool_calls: [
        {
          id: "c1",
          type: "function",
          function: {
            name: "write_file",
            arguments: JSON.stringify({ path: "feito.txt", content: "ok" }),
          },
        },
      ],
    },
    { content: "implementei" },
    { content: "APROVADO\nok" },
  ]);
  const dir = projetoGit({ llmUrl: url });
  const s1 = await interruptedInImplement(dir);
  git(dir, "commit", "-q", "--allow-empty", "-m", "fora do run");
  const refused = await cli(dir, ["resume", s1.runId]);
  expect(refused.code).toBe(1);
  expect(refused.stderr).toContain("HEAD mudou");
  expect(refused.stderr).toContain("--force");
  const forced = await cli(dir, ["resume", s1.runId, "--force"]);
  expect(forced.stderr).not.toContain("HEAD mudou");
  expect(forced.code).toBe(0);
}, 30_000);
