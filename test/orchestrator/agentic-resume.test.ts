// Emenda Q48/OOM (R2): o run `--agentic` grava um checkpoint mínimo (state.json) no início e a cada
// commit/delegação; `hx resume` de um run agêntico morto relança o gerente na mesma árvore com um
// handoff. A morte do processo é simulada apagando o report.json (o OOM nunca chega a gravá-lo).
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import { LLMError, type LLMReply, type Message } from "../../src/kernel/llm.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";
import { isAgenticRunDir, loadResumeState } from "../../src/workflows/runner.ts";

const git = (cwd: string, ...args: string[]): string => {
  const r = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString().trim();
};

function projeto(): string {
  const d = mkdtempSync(join(tmpdir(), "hx-ag-resume-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  writeFileSync(
    join(d, ".ai", "agents", "manager.md"),
    "---\nname: manager\ndescription: gerente\ntools: read_file\n---\nvocê é o gerente\n",
  );
  writeFileSync(
    join(d, "config.toml"),
    '[operations]\nbackend = "local"\n[models]\nmain = "fake/m"\n[budget_agentic]\nmax_llm_calls = 5\n',
  );
  writeFileSync(join(d, ".gitignore"), ".ai/runs/\n");
  git(d, "init", "-q", "-b", "trabalho");
  git(d, "-c", "user.name=t", "-c", "user.email=t@t", "add", "-A");
  git(d, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "inicial");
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

type Step = (messages: Message[]) => LLMReply;

class FakeLLM {
  defaultModel = "fake/m";
  prompts: string[] = [];
  constructor(private script: Step[]) {}
  async complete(messages: Message[]) {
    this.prompts.push(
      messages.map((m) => (typeof m.content === "string" ? m.content : "")).join("\n"),
    );
    const step = this.script.shift();
    if (!step) throw new LLMError("roteiro acabou");
    return step(messages);
  }
}

async function orchWith(dir: string, llm: FakeLLM): Promise<Orchestrator> {
  const orch = await Orchestrator.create(await loadConfig(dir), { echo: false });
  orch.llm = llm as never;
  orch.rebuildRegistry();
  return orch;
}

const readState = (runDir: string) =>
  JSON.parse(readFileSync(join(runDir, "state.json"), "utf8")) as Record<string, unknown>;

test("O2: state.json do agentic no início e a cada commit/delegação", async () => {
  const dir = projeto();
  const seen: Record<string, unknown>[] = [];
  let orch: Orchestrator | undefined;
  const runDir = () => join(dir, ".ai", "runs", orch?.runId ?? "");
  const fake = new FakeLLM([
    () => {
      seen.push(readState(runDir()));
      orch?.log.emit("delegate", { agent: "coder", task: "x" });
      seen.push(readState(runDir()));
      orch?.log.emit("delegate_done", { agent: "coder", ok: true });
      seen.push(readState(runDir()));
      writeFileSync(join(dir, "a.txt"), "a\n");
      git(dir, "add", "a.txt");
      git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "feat: a");
      orch?.log.emit("commit_done", { message: "feat: a", sha: git(dir, "rev-parse", "HEAD") });
      seen.push(readState(runDir()));
      return reply({ content: "entreguei" });
    },
  ]);
  orch = await orchWith(dir, fake);
  const base = git(dir, "rev-parse", "HEAD");
  const s = await orch.runAgentic("faça a.txt");
  expect(s.outcome).toBe("completed");
  const [start, delegating, delegated, committed] = seen;
  expect(start).toMatchObject({
    mode: "agentic",
    runId: s.runId,
    task: "faça a.txt",
    phase: "RUN",
    branch: "trabalho",
    baseCommit: base,
    head: base,
    commits: [],
    delegations: 0,
    boundary: { kind: "start" },
  });
  expect(start?.spend).toBeDefined();
  expect(delegating).toMatchObject({ boundary: { kind: "delegate", agent: "coder" } });
  expect(delegated).toMatchObject({
    delegations: 1,
    boundary: { kind: "delegate_done", agent: "coder" },
  });
  const sha = git(dir, "rev-parse", "HEAD");
  expect(committed).toMatchObject({
    head: sha,
    commits: [{ sha, message: "feat: a" }],
    boundary: { kind: "commit" },
  });
  expect(isAgenticRunDir(s.runDir)).toBe(true);
  // O loader do workflow não confunde o checkpoint agêntico com fases.
  expect(() => loadResumeState(s.runDir)).toThrow(/agêntico/);
});

test("O3: resume de run agêntico morto relança o gerente na mesma árvore com handoff", async () => {
  const dir = projeto();
  let orch1: Orchestrator | undefined;
  const first = new FakeLLM([
    () => {
      writeFileSync(join(dir, "a.txt"), "a\n");
      git(dir, "add", "a.txt");
      git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "feat: parte 1");
      orch1?.log.emit("commit_done", {
        message: "feat: parte 1",
        sha: git(dir, "rev-parse", "HEAD"),
      });
      // Trabalho ainda não commitado quando o processo "morre".
      writeFileSync(join(dir, "b.txt"), "pela metade\n");
      throw new LLMError("simula a morte depois do commit");
    },
  ]);
  orch1 = await orchWith(dir, first);
  const base = git(dir, "rev-parse", "HEAD");
  const s1 = await orch1.runAgentic("entregue a.txt e b.txt");
  const sha1 = git(dir, "rev-parse", "HEAD");
  // OOM: o processo nunca grava o report.json.
  rmSync(join(s1.runDir, "report.json"));

  const second = new FakeLLM([() => reply({ content: "terminei b.txt" })]);
  const orch2 = await orchWith(dir, second);
  const s2 = await orch2.resumeAgentic(s1.runId);
  expect(s2.outcome).toBe("completed");
  expect(s2.resumedFrom).toBe(s1.runId);
  expect(s2.runId).not.toBe(s1.runId);
  const prompt = second.prompts[0] ?? "";
  expect(prompt).toContain("entregue a.txt e b.txt");
  expect(prompt).toContain(`## Resuming run ${s1.runId}`);
  expect(prompt).toContain("after its last commit");
  expect(prompt).toContain(`${sha1.slice(0, 12)} feat: parte 1`);
  expect(prompt).toContain("branch trabalho");
  expect(prompt).toContain("b.txt");
  const st = readState(s2.runDir);
  expect(st).toMatchObject({
    resumedFrom: s1.runId,
    baseCommit: base,
    commits: [{ sha: sha1, message: "feat: parte 1" }],
  });
  const events = readFileSync(join(s2.runDir, "events.jsonl"), "utf8");
  expect(events).toContain(`"resumedFrom":"${s1.runId}"`);
});

test("O3: resume agêntico recusa run concluído e HEAD mudado sem --force", async () => {
  const dir = projeto();
  const done = await (
    await orchWith(dir, new FakeLLM([() => reply({ content: "ok" })]))
  ).runAgentic("t");
  await expect((await orchWith(dir, new FakeLLM([]))).resumeAgentic(done.runId)).rejects.toThrow(
    /já concluído/,
  );

  const dead = await (await orchWith(dir, new FakeLLM([]))).runAgentic("t2");
  rmSync(join(dead.runDir, "report.json"));
  writeFileSync(join(dir, "fora.txt"), "x\n");
  git(dir, "add", "fora.txt");
  git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "fora do run");
  await expect((await orchWith(dir, new FakeLLM([]))).resumeAgentic(dead.runId)).rejects.toThrow(
    /HEAD mudou/,
  );
  const forced = await (
    await orchWith(dir, new FakeLLM([() => reply({ content: "ok" })]))
  ).resumeAgentic(dead.runId, { force: true });
  expect(forced.resumedFrom).toBe(dead.runId);
  expect(existsSync(join(forced.runDir, "state.json"))).toBe(true);
});
