// Q30 (SPEC-0013): integração do isolamento por worktree com git real e o registro
// de produção (`Orchestrator.rebuildRegistry`), sem registro falso.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import type { LLMReply, Message } from "../../src/kernel/llm.ts";
import { git } from "../../src/operations/worktree.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";

async function projeto(): Promise<string> {
  const d = mkdtempSync(join(tmpdir(), "hx-wt-int-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  writeFileSync(
    join(d, ".ai", "agents", "main.md"),
    "---\nname: main\ndescription: d\ntools: read_file\n---\nprompt de main\n",
  );
  writeFileSync(
    join(d, ".ai", "agents", "worker.md"),
    "---\nname: worker\ndescription: escreve\ntools: write_file, read_file\n---\nprompt de worker\n",
  );
  writeFileSync(join(d, "config.toml"), '[operations]\nbackend = "local"\n');
  writeFileSync(join(d, ".gitignore"), ".ai/runs/\nnode_modules/\n");
  writeFileSync(join(d, "base.txt"), "base\n");
  // node_modules real no pai: o worktree do filho recebe uma cópia
  mkdirSync(join(d, "node_modules"));
  await git(d, ["init", "-q"]);
  await git(d, ["config", "user.email", "t@t"]);
  await git(d, ["config", "user.name", "t"]);
  await git(d, ["add", "."]);
  await git(d, ["commit", "-qm", "init"]);
  return d;
}

const reply = (o: Partial<LLMReply>): LLMReply => ({
  content: null,
  toolCalls: [],
  raw: null,
  usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 },
  provider: null,
  ...o,
});
const call = (id: string, name: string, args: object) => ({
  id,
  name,
  arguments: JSON.stringify(args),
});

class ScriptLLM {
  defaultModel = "fake/m";
  seen: Message[][] = [];
  constructor(private script: LLMReply[]) {}
  async complete(m: Message[]): Promise<LLMReply> {
    this.seen.push(m.slice());
    return this.script.shift() ?? reply({ content: "fim" });
  }
}

async function orch(dir: string, llm: ScriptLLM): Promise<Orchestrator> {
  const o = new Orchestrator(await loadConfig(dir), { echo: false });
  o.llm = llm as never;
  o.rebuildRegistry();
  return o;
}

test("Q30.7 produção: spawn_team expõe `isolation` com backend local", async () => {
  const o = await orch(await projeto(), new ScriptLLM([]));
  const spawn = o.registry.get("spawn_team");
  const props = (spawn?.parameters as { properties: Record<string, unknown> }).properties;
  expect(Object.keys(props)).toContain("isolation");
});

test("Q30.8 produção: ferramentas do filho presas ao worktree; o resultado volta por patch", async () => {
  const dir = await projeto();
  const llm = new ScriptLLM([
    reply({
      toolCalls: [
        call("1", "write_file", { path: "dentro.txt", content: "D\n" }),
        call("2", "write_file", { path: "../fora.txt", content: "X\n" }),
        call("3", "write_file", { path: join(dir, "absoluto.txt"), content: "X\n" }),
        call("4", "write_file", { path: "node_modules/via-symlink.txt", content: "X\n" }),
      ],
    }),
    reply({ content: "feito" }),
  ]);
  const o = await orch(dir, llm);
  const out = await o.registry
    .get("spawn_team")!
    .fn({ isolation: "worktree", assignments: JSON.stringify([{ agent: "worker", task: "t" }]) });
  expect(out).toContain("patch worker#0: applied");
  // o que o filho escreveu dentro do worktree chega ao principal só pelo patch
  expect(readFileSync(join(dir, "dentro.txt"), "utf8")).toBe("D\n");
  // escritas fora do worktree são negadas, inclusive o caminho absoluto do repo principal
  expect(existsSync(join(dir, "absoluto.txt"))).toBe(false);
  expect(existsSync(join(dir, "node_modules", "via-symlink.txt"))).toBe(false);
  const toolMsgs = (llm.seen[1] ?? [])
    .filter((m) => m.role === "tool")
    .map((m) => String(m.content));
  expect(toolMsgs).toHaveLength(4);
  // `..` é negado; o caminho absoluto é rebaseado na raiz do Sandbox (fica dentro do
  // worktree), nunca no repo principal. R7: o node_modules do filho é cópia própria — a
  // escrita fica nele e não volta pelo patch.
  expect(toolMsgs[1]).toContain("outside the sandbox");
  expect(toolMsgs[3]).toContain("written");
  // o worktree foi removido
  const list = (await git(dir, ["worktree", "list", "--porcelain"])).stdout;
  expect(list.split("\n").filter((l) => l.startsWith("worktree "))).toHaveLength(1);
});

test("R7.3 o shell do filho não escreve no node_modules do pai", async () => {
  const dir = await projeto();
  writeFileSync(join(dir, "node_modules", "dep.js"), "orig\n");
  writeFileSync(
    join(dir, "config.toml"),
    '[operations]\nbackend = "local"\n[tools]\nallow_commands = ["touch", "rm", "cat"]\n',
  );
  writeFileSync(
    join(dir, ".ai", "agents", "worker.md"),
    "---\nname: worker\ndescription: shell\ntools: run_command\n---\nprompt de worker\n",
  );
  const llm = new ScriptLLM([
    reply({
      toolCalls: [
        call("1", "run_command", { command: "touch node_modules/do-filho.txt" }),
        call("2", "run_command", { command: "rm node_modules/dep.js" }),
      ],
    }),
    reply({ content: "feito" }),
  ]);
  const o = await orch(dir, llm);
  await o.registry
    .get("spawn_team")!
    .fn({ isolation: "worktree", assignments: JSON.stringify([{ agent: "worker", task: "t" }]) });
  const toolMsgs = (llm.seen[1] ?? [])
    .filter((m) => m.role === "tool")
    .map((m) => String(m.content));
  expect(toolMsgs).toHaveLength(2);
  expect(toolMsgs.join("\n")).not.toContain("BLOCKED");
  expect(existsSync(join(dir, "node_modules", "do-filho.txt"))).toBe(false);
  expect(readFileSync(join(dir, "node_modules", "dep.js"), "utf8")).toBe("orig\n");
});
