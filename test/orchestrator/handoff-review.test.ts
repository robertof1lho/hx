// SPEC-0013 Q23 (auditoria ondas 1-5): o revisor recebe o diff com arquivos novos e,
// quando o git falha, um aviso explícito ("diff indisponível") + evento, não um
// prompt sem diff em silêncio. Orquestrador real, LLM falso, git real.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import type { LLMReply, Message } from "../../src/kernel/llm.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";

const EMPTY_HOME = mkdtempSync(join(tmpdir(), "hx-home-empty-"));
const PREV_HOME = process.env.HX_HOME;
beforeAll(() => {
  process.env.HX_HOME = EMPTY_HOME;
});
afterAll(() => {
  // biome-ignore lint/performance/noDelete: remover a env var, não vazá-la como "undefined"
  if (PREV_HOME === undefined) delete process.env.HX_HOME;
  else process.env.HX_HOME = PREV_HOME;
});

function projeto(): string {
  const d = mkdtempSync(join(tmpdir(), "hx-q23-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  writeFileSync(
    join(d, ".ai", "agents", "main.md"),
    "---\nname: main\ndescription: d\ntools: write_file\n---\nprompt de main\n",
  );
  writeFileSync(
    join(d, ".ai", "agents", "reviewer.md"),
    "---\nname: reviewer\ndescription: d\ntools: read_file\n---\nprompt de reviewer\n",
  );
  writeFileSync(
    join(d, "config.toml"),
    '[operations]\nbackend = "local"\n[models]\nmain = "fake/coder"\nreviewer = "fake/reviewer"\n[validation]\nreview_enabled = true\n[[validation.gates]]\nname = "trivial"\ncmd = "true"\n',
  );
  return d;
}

class SpyLLM {
  seen: { model: string | null; messages: Message[] }[] = [];
  defaultModel = "fake/coder";
  async complete(m: Message[], _t: unknown, model: string | null): Promise<LLMReply> {
    this.seen.push({ model: model ?? this.defaultModel, messages: m });
    return {
      content: model === "fake/reviewer" ? "APROVADO\nok" : "pronto",
      toolCalls: [],
      raw: null,
      usage: { inputTokens: 10, outputTokens: 2, costUsd: 0.0001 },
      provider: null,
    };
  }
  reviewerPrompt(): string {
    const rev = this.seen.find((s) => s.model === "fake/reviewer");
    return JSON.stringify(rev?.messages[1] ?? "");
  }
}

async function orchFor(dir: string): Promise<{ orch: Orchestrator; spy: SpyLLM }> {
  const orch = new Orchestrator(await loadConfig(dir), { echo: false });
  const spy = new SpyLLM();
  orch.llm = spy as never;
  orch.rebuildRegistry();
  return { orch, spy };
}

function events(runDir: string): Record<string, unknown>[] {
  const path = join(runDir, "events.jsonl");
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

test("Q23.3: arquivo novo não rastreado chega ao prompt do reviewer", async () => {
  const dir = projeto();
  const git = (...args: string[]) =>
    Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "base");
  writeFileSync(join(dir, "novo.ts"), "export const marcadorQ23Novo = 1;\n");
  const { orch, spy } = await orchFor(dir);
  await orch.run("crie o arquivo novo.ts");
  const prompt = spy.reviewerPrompt();
  expect(prompt).toContain("novo.ts");
  expect(prompt).toContain("marcadorQ23Novo");
}, 15_000);

test("Q23.4: sem git, o reviewer recebe 'diff indisponível' e o run emite evento", async () => {
  const dir = projeto(); // diretório temporário fora de qualquer repo git
  const { orch, spy } = await orchFor(dir);
  const s = await orch.run("tarefa");
  expect(spy.reviewerPrompt()).toContain("diff unavailable");
  const ev = events(s.runDir).find((e) => e.kind === "review_diff_unavailable");
  expect(ev).toBeDefined();
  expect(String(ev?.error ?? "")).toContain("exit");
}, 15_000);
