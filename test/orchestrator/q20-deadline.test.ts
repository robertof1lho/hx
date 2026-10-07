// SPEC-0013 Q20.3 (D1) — o filho de delegate/spawn_team roda até ESTOURAR o prazo
// herdado: time_limit no filho e no run, failureClass budget. (O teste de
// onda3-integracao só confirma que o prazo CHEGA ao filho.)
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import type { LLMReply, Message } from "../../src/kernel/llm.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";
import { esperarSemProcesso, sleepUnico } from "../proc-util.ts";

// ADR-0027 / SPEC-0014 W6: process groups and pgrep are POSIX-only (the kill-the-group checks use them).
const hasShell =
  process.platform !== "win32" && Bun.which("sh") !== null && Bun.which("pgrep") !== null;

function projeto(): string {
  const d = mkdtempSync(join(tmpdir(), "hx-q20dl-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  const tools = "write_file, read_file, run_command, delegate, spawn_team";
  for (const n of ["main", "manager", "worker"]) {
    writeFileSync(
      join(d, ".ai", "agents", `${n}.md`),
      `---\nname: ${n}\ndescription: d\ntools: ${tools}\n---\nprompt de ${n}\n`,
    );
  }
  writeFileSync(
    join(d, "config.toml"),
    `[operations]\nbackend = "local"\n[models]\nmain = "fake/coder"\n[budget]\nmax_correction_loops = 1\nmax_wall_seconds = 3\n[tools]\nallow_commands = ["sleep", "test"]\n[validation]\nreview_enabled = false\n`,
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

// Roteiro sequencial: o pai (main) delega; o filho roda `sleep`.
class FakeLLM {
  defaultModel = "fake/coder";
  constructor(private script: LLMReply[]) {}
  async complete(_m: Message[], _t: unknown, _model: string | null) {
    return this.script.shift() ?? reply({ content: "fim do roteiro" });
  }
}

async function orch(dir: string, fake: FakeLLM) {
  const cfg = await loadConfig(dir);
  const o = new Orchestrator(cfg, { echo: false });
  o.llm = fake as never;
  o.rebuildRegistry();
  const log: { kind: string; agent?: string }[] = [];
  o.log.subscribers.push((r) =>
    log.push({ kind: String(r.kind), agent: r.agent === undefined ? undefined : String(r.agent) }),
  );
  return { o, log };
}

test.skipIf(!hasShell)(
  "Q20.3 (e2e): delegate — filho estoura o prazo herdado → time_limit no filho e no run, classe budget",
  async () => {
    const dorme = sleepUnico(71);
    const fake = new FakeLLM([
      reply({ toolCalls: [tc("1", "delegate", { agent: "manager", task: "durma" })] }), // main
      reply({ toolCalls: [tc("2", "run_command", { command: dorme })] }), // manager
    ]);
    const { o, log } = await orch(projeto(), fake);
    const t0 = performance.now();
    const s = await o.run("delegue");
    expect(performance.now() - t0).toBeLessThan(10_000);
    // o filho (manager) foi quem estourou, não só o pai
    expect(log.some((r) => r.kind === "time_limit" && r.agent === "manager")).toBe(true);
    expect(s.outcome).toBe("time_limit");
    expect(s.failureClass).toBe("budget");
    expect(await esperarSemProcesso(dorme)).toBe(true);
  },
  25_000,
);

test.skipIf(!hasShell)(
  "Q20.3 (e2e): spawn_team — membro estoura o prazo herdado → time_limit no membro e no run, classe budget",
  async () => {
    const dorme = sleepUnico(73);
    const fake = new FakeLLM([
      reply({
        toolCalls: [
          tc("1", "spawn_team", {
            assignments: JSON.stringify([{ agent: "worker", task: "durma" }]),
          }),
        ],
      }), // main
      reply({ toolCalls: [tc("2", "run_command", { command: dorme })] }), // worker
    ]);
    const { o, log } = await orch(projeto(), fake);
    const t0 = performance.now();
    const s = await o.run("monte o time");
    expect(performance.now() - t0).toBeLessThan(10_000);
    expect(log.some((r) => r.kind === "time_limit" && r.agent === "worker")).toBe(true);
    expect(s.outcome).toBe("time_limit");
    expect(s.failureClass).toBe("budget");
    expect(await esperarSemProcesso(dorme)).toBe(true);
  },
  25_000,
);
