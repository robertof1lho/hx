// Integração do pacote 1 (D4 + revisão): o agente que commita dentro do IMPLEMENT tinha o trabalho
// salvo (D4), mas a REVIEW diffava contra o HEAD atual e o revisor via um diff vazio. A revisão
// compara contra o commit do início do run (`baseCommit`).
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import type { LLMReply, Message } from "../../src/kernel/llm.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";

const hasGit = Bun.which("git") !== null;

const reply = (o: Partial<LLMReply>): LLMReply => ({
  content: null,
  toolCalls: [],
  raw: null,
  usage: { inputTokens: 10, outputTokens: 10, costUsd: 0 },
  provider: null,
  ...o,
});
const call = (id: string, name: string, args: Record<string, unknown>) =>
  reply({ toolCalls: [{ id, name, arguments: JSON.stringify(args) }] });

function projeto(): string {
  const d = mkdtempSync(join(tmpdir(), "hx-review-base-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  writeFileSync(
    join(d, ".ai", "agents", "main.md"),
    "---\nname: main\ndescription: d\ntools: write_file, read_file, run_command\n---\nprompt de main\n",
  );
  writeFileSync(
    join(d, ".ai", "agents", "reviewer.md"),
    "---\nname: reviewer\ndescription: d\ntools: read_file\n---\nprompt de reviewer\n",
  );
  writeFileSync(
    join(d, "config.toml"),
    '[operations]\nbackend = "local"\n[models]\nmain = "fake/coder"\nreviewer = "fake/reviewer"\n[budget]\nmax_correction_loops = 1\n[validation]\nreview_enabled = true\n[[validation.gates]]\nname = "ok"\ncmd = "true"\n[tools]\nallow_commands = ["git add", "git commit"]\n[permissions]\nmode = "auto"\n',
  );
  const git = (...a: string[]) => Bun.spawnSync(["git", ...a], { cwd: d });
  git("init", "-q");
  git("config", "user.email", "t@t");
  git("config", "user.name", "t");
  writeFileSync(join(d, "LEIAME.md"), "base\n");
  git("add", "-A");
  git("commit", "-qm", "base");
  return d;
}

class Roteiro {
  defaultModel = "fake/coder";
  reviewerCalls: Message[][] = [];
  private main: LLMReply[] = [
    call("w1", "write_file", { path: "feito.txt", content: "trabalho commitado\n" }),
    call("g1", "run_command", { command: "git add feito.txt" }),
    call("g2", "run_command", { command: "git commit -qm feito" }),
    reply({ content: "DONE\nfeito" }),
  ];
  unavailable(): boolean {
    return false;
  }
  async complete(m: Message[]): Promise<LLMReply> {
    const system = String(m.find((x) => x.role === "system")?.content ?? "");
    if (system.includes("prompt de reviewer")) {
      this.reviewerCalls.push(structuredClone(m));
      return reply({ content: "APPROVED\nok" });
    }
    return this.main.shift() ?? reply({ content: "fim" });
  }
}

test.skipIf(!hasGit)(
  "o revisor vê o trabalho que o agente commitou durante o run (diff contra o início do run)",
  async () => {
    const dir = projeto();
    const llm = new Roteiro();
    const o = new Orchestrator(await loadConfig(dir), { echo: false });
    o.llm = llm as never;
    o.rebuildRegistry();
    await o.run("Crie feito.txt e commite.");
    expect(llm.reviewerCalls.length).toBeGreaterThan(0);
    const texto = JSON.stringify(llm.reviewerCalls[0]);
    expect(texto).toContain("feito.txt");
    expect(texto).toContain("trabalho commitado");
  },
  30_000,
);
