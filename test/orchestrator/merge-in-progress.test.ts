// KIT X7: run que começa no meio de um `git merge` parado em conflito recebe no `<run_context>`
// os arquivos em conflito e as mensagens de commit dos dois lados, lidas pelo harness — o
// allowlist do projeto pode não ter `git log`, e a intenção de cada lado está nas mensagens.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import type { LLMReply, Message } from "../../src/kernel/llm.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";
import { readMergeInProgress } from "../../src/orchestrator/merge-in-progress.ts";
import { mergeBlock } from "../../src/prompts/run-context.ts";

function sh(root: string, ...args: string[]): void {
  Bun.spawnSync(["git", ...args], { cwd: root, stdout: "pipe", stderr: "pipe" });
}

function commit(root: string, file: string, body: string, msg: string): void {
  writeFileSync(join(root, file), body);
  sh(root, "add", "-A");
  sh(root, "commit", "-q", "-m", msg);
}

/** main e feature mexem na mesma linha de `preco.ts`; `git merge feature` para em conflito. */
function repoEmConflito(): string {
  const root = mkdtempSync(join(tmpdir(), "hx-merge-"));
  sh(root, "init", "-q", "-b", "main");
  sh(root, "config", "user.name", "t");
  sh(root, "config", "user.email", "t@t");
  writeFileSync(
    join(root, "config.toml"),
    '[operations]\nbackend = "local"\n[models]\nmain = "fake/coder"\n[validation]\nreview_enabled = false\n',
  );
  commit(root, "preco.ts", "export const taxa = 1;\n", "base");
  sh(root, "checkout", "-q", "-b", "feature");
  commit(
    root,
    "preco.ts",
    "export const taxa = 2;\n",
    "feat: taxa 2\n\nA taxa sobe para 2 por exigência fiscal; não arredondar.",
  );
  sh(root, "checkout", "-q", "main");
  commit(root, "preco.ts", "export const taxa = 1.5;\n", "fix: taxa 1.5 para clientes antigos");
  sh(root, "merge", "-q", "feature");
  mkdirSync(join(root, ".ai", "agents"), { recursive: true });
  writeFileSync(
    join(root, ".ai", "agents", "main.md"),
    "---\nname: main\ndescription: d\ntools: read_file\n---\nprompt de main\n",
  );
  return root;
}

test("X7: fora de merge, ou fora de git, não há bloco", () => {
  const plain = mkdtempSync(join(tmpdir(), "hx-merge-nogit-"));
  expect(readMergeInProgress(plain)).toBeNull();
  const root = mkdtempSync(join(tmpdir(), "hx-merge-clean-"));
  sh(root, "init", "-q");
  sh(root, "config", "user.name", "t");
  sh(root, "config", "user.email", "t@t");
  commit(root, "a.txt", "a\n", "base");
  expect(readMergeInProgress(root)).toBeNull();
});

test("X7: merge parado lê os arquivos em conflito e as mensagens inteiras de cada lado", () => {
  const m = readMergeInProgress(repoEmConflito());
  expect(m?.conflicted).toEqual(["preco.ts"]);
  expect(m?.ours.map((c) => c.message)).toEqual(["fix: taxa 1.5 para clientes antigos"]);
  expect(m?.theirs.map((c) => c.message)).toEqual([
    "feat: taxa 2\n\nA taxa sobe para 2 por exigência fiscal; não arredondar.",
  ]);
  expect(m?.theirsRef).toBe("feature");
});

test("X7: o bloco tem lados rotulados, mensagens indentadas e corta lados longos", () => {
  const many = Array.from({ length: 25 }, (_, i) => ({ sha: `s${i}`, message: `m${i}` }));
  const text = mergeBlock({
    conflicted: ["a.ts"],
    ours: [{ sha: "abc1234", message: "fix: x\n\nporque y" }],
    theirs: many,
    omittedOurs: 0,
    omittedTheirs: 5,
    theirsRef: "feature",
  });
  expect(text.startsWith("<merge_in_progress>\n")).toBe(true);
  expect(text.endsWith("\n</merge_in_progress>")).toBe(true);
  expect(text).toContain("conflicted files:\n- a.ts");
  expect(text).toContain("ours (HEAD)");
  expect(text).toContain("- abc1234 fix: x\n\n  porque y");
  expect(text).toContain("theirs (feature)");
  expect(text).toContain("(5 older commits not shown)");
});

test("X7: o run iniciado no meio do merge leva o bloco ao <run_context> do agente", async () => {
  const root = repoEmConflito();
  const first: string[] = [];
  const fake = {
    defaultModel: "fake/coder",
    async complete(messages: Message[]): Promise<LLMReply> {
      if (!messages.some((m) => m.role === "assistant")) {
        first.push(String(messages.find((m) => m.role === "user")?.content ?? ""));
      }
      return {
        content: "fim",
        toolCalls: [],
        raw: null,
        usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 },
        provider: null,
      };
    },
  };
  const orch = new Orchestrator(await loadConfig(root), { echo: false });
  orch.llm = fake as never;
  orch.rebuildRegistry();
  await orch.run("conclua o merge");
  const ctx = first[0] ?? "";
  const runCtx = ctx.slice(0, ctx.indexOf("</run_context>"));
  expect(runCtx).toContain("<merge_in_progress>");
  expect(runCtx).toContain("- preco.ts");
  expect(runCtx).toContain("A taxa sobe para 2 por exigência fiscal; não arredondar.");
  expect(runCtx).toContain("fix: taxa 1.5 para clientes antigos");
});
