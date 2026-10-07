// SPEC-0013 Q55 (critérios 3 a 6): modo auto de ponta a ponta no Orchestrator, sem humano no
// caminho — workflow, --agentic (filho bloqueado → gerente autoriza → nova delegação roda),
// piso que nem a autoridade passa, workers, eventos de auditoria e o padrão strict intacto.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import type { LLMReply, Message } from "../../src/kernel/llm.ts";
import { AgentLoop } from "../../src/kernel/loop.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";
import { AUTHORIZATIONS_FILE, listAuthorizations } from "../../src/permissions/auto.ts";

const hasShell = Bun.which("sh") !== null;

function projeto(mode: "auto" | null, mainAuthority = false): string {
  const d = mkdtempSync(join(tmpdir(), "hx-perm-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  const tools = "write_file, read_file, run_command, delegate";
  const authority: Record<string, boolean> = { manager: true, main: mainAuthority, worker: false };
  for (const n of ["main", "manager", "worker"]) {
    writeFileSync(
      join(d, ".ai", "agents", `${n}.md`),
      `---\nname: ${n}\ndescription: d\ntools: ${tools}\n${authority[n] ? "authority: true\n" : ""}---\nprompt de ${n}\n`,
    );
  }
  const perm = mode ? `[permissions]\nmode = "${mode}"\n` : "";
  writeFileSync(
    join(d, "config.toml"),
    `[operations]\nbackend = "local"\n[models]\nmain = "fake/coder"\n[tools]\nallow_commands = ["ls"]\n[validation]\nreview_enabled = false\n${perm}`,
  );
  writeFileSync(join(d, "lixo.txt"), "x");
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
const cmd = (id: string, command: string) =>
  reply({ toolCalls: [tc(id, "run_command", { command })] });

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

/** Resultado da tool `id` no histórico visto pelo LLM. */
const resultOf = (llm: ScriptedLLM, id: string): string => {
  for (const turn of llm.seen) {
    const m = turn.find((x) => x.role === "tool" && x.tool_call_id === id);
    if (m) return String(m.content);
  }
  return "";
};

test.skipIf(!hasShell)(
  "Q55.3 workflow: benigno fora da allowlist roda (auto_command); destrutivo sem autoridade e sem gerente é BLOCKED",
  async () => {
    const dir = projeto("auto");
    const llm = new ScriptedLLM([
      cmd("1", "echo oi"),
      cmd("2", "rm -f lixo.txt"),
      reply({ content: "pronto" }),
    ]);
    const { o, events } = await orch(dir, llm);
    const s = await o.run("diga oi");
    expect(s.outcome).toBe("completed");
    expect(resultOf(llm, "1")).toStartWith("exit=0");
    expect(events.find((e) => e.kind === "auto_command")).toMatchObject({
      agent: "main",
      command: "echo oi",
      classification: "benign",
      authorizedBy: "auto",
    });
    expect(resultOf(llm, "2")).toContain("this run has no manager to authorize it");
    expect(existsSync(join(dir, "lixo.txt"))).toBe(true);
    expect(events.find((e) => e.kind === "auto_blocked")).toMatchObject({
      agent: "main",
      floor: false,
      classification: "destructive",
    });
    const report = JSON.parse(readFileSync(join(s.runDir, "report.json"), "utf8"));
    expect(report.warnings).toContain("auto_without_jail");
  },
  20_000,
);

test.skipIf(!hasShell)(
  "Q55.4 autoridade roda o destrutivo; o piso vale até para ela",
  async () => {
    const dir = projeto("auto", true);
    const llm = new ScriptedLLM([
      cmd("1", "rm -f lixo.txt"),
      cmd("2", "rm -f /tmp/hx-q55-nao-existe"),
      cmd("3", "cat .env"),
      reply({ content: "pronto" }),
    ]);
    const { o, events } = await orch(dir, llm);
    await o.run("limpe");
    expect(resultOf(llm, "1")).toStartWith("exit=0");
    expect(existsSync(join(dir, "lixo.txt"))).toBe(false);
    expect(events.find((e) => e.kind === "auto_command")).toMatchObject({
      authorizedBy: "authority",
      classification: "destructive",
    });
    expect(resultOf(llm, "2")).toStartWith("BLOCKED: hard floor of auto mode");
    expect(resultOf(llm, "3")).toStartWith("BLOCKED: hard floor of auto mode");
    expect(events.filter((e) => e.kind === "auto_blocked" && e.floor === true)).toHaveLength(2);
  },
  20_000,
);

test.skipIf(!hasShell)(
  "Q55.5 --agentic: filho bloqueado pede ao gerente; authorize + nova delegação roda; auditoria",
  async () => {
    const dir = projeto(null);
    const llm = new ScriptedLLM([
      reply({ toolCalls: [tc("d1", "delegate", { agent: "worker", task: "apague lixo.txt" })] }),
      cmd("w1", "rm -f lixo.txt"), // worker, 1ª delegação
      reply({ content: "precisa de autorização: rm -f lixo.txt" }),
      reply({
        toolCalls: [
          tc("a1", "authorize", { agent: "worker", pattern: "rm -f lixo.txt", reason: "tarefa" }),
          tc("a2", "authorize", { agent: "worker", pattern: "sudo rm x", reason: "não" }),
        ],
      }),
      reply({ toolCalls: [tc("d2", "delegate", { agent: "worker", task: "apague lixo.txt" })] }),
      cmd("w2", "rm -f lixo.txt"), // worker, 2ª delegação
      reply({ content: "apagado" }),
      reply({ content: "entreguei" }), // gerente
    ]);
    const { o, events } = await orch(dir, llm, "auto");
    await o.runAgentic("apague lixo.txt");
    expect(resultOf(llm, "w1")).toStartWith("BLOCKED: needs authorization from the manager");
    expect(resultOf(llm, "a1")).toStartWith("ok: g1");
    expect(resultOf(llm, "a2")).toStartWith("ERROR: authorization refused: hard floor");
    expect(resultOf(llm, "w2")).toStartWith("exit=0");
    expect(existsSync(join(dir, "lixo.txt"))).toBe(false);
    expect(events.find((e) => e.kind === "authorization_granted")).toMatchObject({
      grantId: "g1",
      by: "manager",
      agent: "worker",
      pattern: "rm -f lixo.txt",
    });
    expect(events.find((e) => e.kind === "auto_command" && e.agent === "worker")).toMatchObject({
      authorizedBy: "manager:g1",
    });
    expect(existsSync(join(o.runDir, AUTHORIZATIONS_FILE))).toBe(true);
    expect(listAuthorizations(o.cfg.runsDir).map((g) => g.pattern)).toEqual(["rm -f lixo.txt"]);
  },
  20_000,
);

test("Q55.5 workers usam a política do auto (sem gerente); strict não liga nada", async () => {
  const { o } = await orch(projeto("auto"), new ScriptedLLM([]));
  const profile = o.profiles.worker;
  if (!profile) throw new Error("sem perfil worker");
  const loop = o.runnerFor(profile, 0, { worker: true });
  expect(loop instanceof AgentLoop && loop.permissions !== undefined).toBe(true);
  const { o: s } = await orch(projeto(null), new ScriptedLLM([]));
  const strict = s.runnerFor(profile, 0, { worker: true });
  expect(strict instanceof AgentLoop && strict.permissions === undefined).toBe(true);
  expect(s.toolsOf(s.profiles.manager ?? profile).get("authorize")).toBeUndefined();
  expect(o.toolsOf(o.profiles.manager ?? profile).get("authorize")).toBeDefined();
  expect(o.toolsOf(profile).get("authorize")).toBeUndefined();
});

test("Q55.1 padrão strict: fora da allowlist é BLOCKED com o caminho do operador, sem evento auto", async () => {
  const llm = new ScriptedLLM([cmd("1", "echo oi"), reply({ content: "pronto" })]);
  const { o, events } = await orch(projeto(null), llm);
  expect(o.permissionMode).toBe("strict");
  await o.run("diga oi");
  expect(events.some((e) => String(e.kind).startsWith("auto_"))).toBe(false);
  const blocked = resultOf(llm, "1");
  expect(blocked).toContain("is not in the allowlist");
  expect(blocked).toContain('[permissions] mode = "auto"');
  expect(blocked).not.toContain("Ask the human to authorize it.");
});
