// Trilha R8: state.json gravado ao INICIAR o workflow (run morto na 1ª fase é retomável) e
// interrupção ordeira do run pelo Orchestrator (`interrupt()` → agente `interrupted` →
// `halted_user`, report/state gravados, snapshot selado).
import { expect, test } from "bun:test";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import type { LLMReply, Message } from "../../src/kernel/llm.ts";
import { FINAL_REF, SNAPSHOT_DIR } from "../../src/kernel/snapshot.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";

function projeto(): string {
  const d = mkdtempSync(join(tmpdir(), "hx-interrupt-"));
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
    `[operations]\nbackend = "local"\n[models]\nmain = "fake/coder"\nreviewer = "fake/reviewer"\n[validation]\nreview_enabled = true\n[[validation.gates]]\nname = "testes"\ncmd = "test -f feito.txt"\n`,
  );
  // snapshot (Q25) exige um repositório git
  Bun.spawnSync(["git", "init", "-q"], { cwd: d });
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
const escreve = (id: string) =>
  reply({
    toolCalls: [
      { id, name: "write_file", arguments: JSON.stringify({ path: "feito.txt", content: "ok" }) },
    ],
  });

/** LLM falso cuja 1ª chamada fica presa até `release()`; as seguintes seguem o roteiro. */
class GatedLLM {
  defaultModel = "fake/coder";
  calls = 0;
  private gate: Promise<void>;
  release!: () => void;
  entered: Promise<void>;
  private enter!: () => void;
  constructor(private script: LLMReply[]) {
    this.gate = new Promise((r) => {
      this.release = r;
    });
    this.entered = new Promise((r) => {
      this.enter = r;
    });
  }
  async complete(_m: Message[], _t: unknown, _model: string | null): Promise<LLMReply> {
    this.calls += 1;
    if (this.calls === 1) {
      this.enter();
      await this.gate;
    }
    const step = this.script.shift();
    if (!step) throw new Error("roteiro do LLM falso esgotado");
    return step;
  }
}

async function orchWith(dir: string, llm: unknown): Promise<Orchestrator> {
  const orch = new Orchestrator(await loadConfig(dir), { echo: false });
  orch.llm = llm as never;
  orch.rebuildRegistry();
  return orch;
}

const json = (p: string) => JSON.parse(readFileSync(p, "utf8"));
const kinds = (runDir: string): string[] =>
  readFileSync(join(runDir, "events.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => String(JSON.parse(l).kind));

test("R8.1: state.json existe logo após o início do workflow, antes do 1º phase_done", async () => {
  const dir = projeto();
  const llm = new GatedLLM([
    escreve("1"),
    reply({ content: "feito" }),
    reply({ content: "APROVADO" }),
  ]);
  const orch = await orchWith(dir, llm);
  const running = orch.run("crie feito.txt");
  await llm.entered; // IMPLEMENT em curso, LLM preso
  const path = join(orch.runDir, "state.json");
  expect(existsSync(path)).toBe(true);
  const st = json(path);
  expect(st.phase).toBe("IMPLEMENT");
  expect(st.history).toEqual([]);
  expect(st.data.resume.task).toBe("crie feito.txt");
  expect(kinds(orch.runDir)).not.toContain("phase_done");
  llm.release();
  expect((await running).outcome).toBe("completed");
}, 20_000);

test("R8.1: run morto na 1ª fase (state.json só com a fase inicial) é retomável e conclui", async () => {
  const dir = projeto();
  const llm = new GatedLLM([]);
  const orch = await orchWith(dir, llm);
  const running = orch.run("crie feito.txt");
  await llm.entered;
  // "processo morto": só o que estava no disco nesse instante sobrevive
  const morto = join(dir, ".ai", "runs", "morto-1");
  mkdirSync(morto, { recursive: true });
  cpSync(join(orch.runDir, "state.json"), join(morto, "state.json"));
  llm.release();
  await running.catch(() => undefined);

  const fake = new GatedLLM([
    escreve("1"),
    reply({ content: "feito" }),
    reply({ content: "APROVADO" }),
  ]);
  fake.release();
  const s = await (await orchWith(dir, fake)).resume("morto-1");
  expect(s.outcome).toBe("completed");
  expect(s.resumedFrom).toBe("morto-1");
}, 20_000);

test("R8.2: interrupt() no meio do IMPLEMENT → halted_user, report/state gravados, snapshot selado, retomável", async () => {
  const dir = projeto();
  const llm = new GatedLLM([escreve("1"), reply({ content: "feito" })]);
  const orch = await orchWith(dir, llm);
  const running = orch.run("crie feito.txt");
  await llm.entered;
  orch.interrupt("SIGINT");
  llm.release();
  const s = await running;
  expect(s.outcome).toBe("halted_user");
  expect(llm.calls).toBe(1); // o agente parou: nenhuma chamada nova ao LLM
  expect(json(join(orch.runDir, "report.json")).outcome).toBe("halted_user");
  const ev = kinds(orch.runDir);
  expect(ev).toContain("run_interrupted");
  expect(ev).toContain("snapshot_sealed");
  const refs = Bun.spawnSync(
    ["git", `--git-dir=${join(orch.runDir, SNAPSHOT_DIR)}`, "show-ref", FINAL_REF],
    { cwd: dir },
  );
  expect(refs.exitCode).toBe(0);

  const fake = new GatedLLM([
    escreve("2"),
    reply({ content: "feito" }),
    reply({ content: "APROVADO" }),
  ]);
  fake.release();
  const s2 = await (await orchWith(dir, fake)).resume(s.runId);
  expect(s2.outcome).toBe("completed");
}, 20_000);

test("R8.2: interrupt() entre fases para antes da próxima fase (nenhuma revisão roda)", async () => {
  const dir = projeto();
  const llm = new GatedLLM([escreve("1"), reply({ content: "feito" })]);
  const orch = await orchWith(dir, llm);
  // interrompe quando o IMPLEMENT termina (antes de VALIDATE/REVIEW)
  orch.log.subscribe((rec) => {
    if (rec.kind === "phase_done" && rec.phase === "IMPLEMENT") orch.interrupt("SIGTERM");
  });
  llm.release();
  const s = await orch.run("crie feito.txt");
  expect(s.outcome).toBe("halted_user");
  expect(llm.calls).toBe(2);
  const st = json(join(orch.runDir, "state.json"));
  expect(st.phase).toBe("VALIDATE");
  expect(readdirSync(orch.runDir)).toContain("report.json");
}, 20_000);
