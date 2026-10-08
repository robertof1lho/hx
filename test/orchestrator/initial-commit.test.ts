// ADR-0038 C4: repositório sem commit ganha o commit "hx init" (só os arquivos do hx) antes do
// trabalho do primeiro run; o commit do run fica só com o trabalho.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import type { LLMReply } from "../../src/kernel/llm.ts";
import { HX_INIT_MESSAGE, ensureInitialCommit } from "../../src/orchestrator/initial-commit.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";

const hasGit = !!Bun.which("git");
const ID = { name: "t", email: "t@t" };

function put(root: string, rel: string, body = "x\n"): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), body);
}

function sh(root: string, ...args: string[]): string {
  return Bun.spawnSync(["git", ...args], { cwd: root, stdout: "pipe" })
    .stdout.toString()
    .trim();
}

/** Como o `hx init`/onboard deixam um projeto novo: arquivos do hx, git sem commit. */
function fresh(): string {
  const root = mkdtempSync(join(tmpdir(), "hx-initcommit-"));
  Bun.spawnSync(["git", "init", "-q"], { cwd: root });
  put(root, ".hx/config.toml", '[operations]\nbackend = "local"\n');
  put(root, ".ai/agents/main.md", "---\nname: main\ndescription: d\n---\np\n");
  put(root, ".ai/runs/velho/events.jsonl", "{}\n");
  put(root, "docs/index.md", "# index\n");
  put(root, "AGENTS.md", "# agents\n");
  put(root, "CLAUDE.md", "@AGENTS.md\n");
  put(root, "src/app.py", "print(1)\n");
  return root;
}

describe.skipIf(!hasGit)("ensureInitialCommit", () => {
  test("só os arquivos do hx, sem .ai/runs; o código da pessoa fica fora", () => {
    const root = fresh();
    const r = ensureInitialCommit(root, ID);
    expect(r.status).toBe("committed");
    expect(sh(root, "log", "--format=%s")).toBe(HX_INIT_MESSAGE);
    const files = sh(root, "ls-files").split("\n");
    expect(files).toEqual(
      expect.arrayContaining([
        ".hx/config.toml",
        ".ai/agents/main.md",
        "docs/index.md",
        "AGENTS.md",
      ]),
    );
    expect(files.some((f) => f.startsWith(".ai/runs"))).toBe(false);
    expect(files).not.toContain("src/app.py");
    expect(sh(root, "status", "--porcelain")).toContain("?? src/");
  });

  test("com commit, sem git ou sem arquivos do hx: não faz nada", () => {
    const root = fresh();
    ensureInitialCommit(root, ID);
    expect(ensureInitialCommit(root, ID)).toEqual({ status: "skipped", reason: "has_commits" });
    const plain = mkdtempSync(join(tmpdir(), "hx-initcommit-nogit-"));
    expect(ensureInitialCommit(plain, ID)).toEqual({ status: "skipped", reason: "not_git" });
    const empty = mkdtempSync(join(tmpdir(), "hx-initcommit-empty-"));
    Bun.spawnSync(["git", "init", "-q"], { cwd: empty });
    expect(ensureInitialCommit(empty, ID)).toEqual({
      status: "skipped",
      reason: "nothing_to_commit",
    });
  });
});

const reply = (o: Partial<LLMReply>): LLMReply => ({
  content: null,
  toolCalls: [],
  raw: null,
  usage: { inputTokens: 10, outputTokens: 2, costUsd: 0 },
  provider: null,
  ...o,
});

test.skipIf(!hasGit)("C4: o primeiro run faz o commit 'hx init' antes do trabalho", async () => {
  const root = fresh();
  put(
    root,
    ".hx/config.toml",
    '[operations]\nbackend = "local"\n[models]\nmain = "fake/m"\n[validation]\nreview_enabled = false\n[[validation.gates]]\nname = "t"\ncmd = "test -f feito.txt"\n',
  );
  put(root, ".gitignore", ".ai/runs/\n");
  put(root, ".ai/agents/main.md", "---\nname: main\ndescription: d\ntools: write_file\n---\np\n");
  let headAtFirstCall = "";
  const script = [
    reply({
      toolCalls: [
        {
          id: "1",
          name: "write_file",
          arguments: JSON.stringify({ path: "feito.txt", content: "ok" }),
        },
      ],
    }),
    reply({ content: "feito" }),
  ];
  const fake = {
    defaultModel: "fake/m",
    complete: async () => {
      headAtFirstCall ||= sh(root, "log", "--format=%s");
      return script.shift() ?? reply({ content: "feito" });
    },
  };
  const cfg = await loadConfig(root);
  const orch = new Orchestrator(cfg, { echo: false });
  orch.llm = fake as never;
  orch.rebuildRegistry();
  const s = await orch.run("crie feito.txt");
  expect(s.outcome).toBe("completed");
  // o commit do hx já existia quando o modelo começou
  expect(headAtFirstCall).toBe(HX_INIT_MESSAGE);
  const files = sh(root, "ls-files").split("\n");
  expect(files).toContain(".hx/config.toml");
  expect(files).not.toContain("feito.txt");
  expect(files).not.toContain("src/app.py");
});

test.skipIf(!hasGit)("onboard e spec não commitam", async () => {
  const root = fresh();
  const cfg = await loadConfig(root);
  const orch = new Orchestrator(cfg, { echo: false });
  (orch as unknown as { ensureInitialCommit(w: string): void }).ensureInitialCommit("onboard");
  (orch as unknown as { ensureInitialCommit(w: string): void }).ensureInitialCommit("spec");
  expect(sh(root, "log", "--format=%s")).toBe("");
});
