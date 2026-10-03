// E1.2: sobreposição por caso (bug plantado) e `no-ui` por caso (tarefas que não são de UI).
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runSuite } from "../../src/eval/runner.ts";
import { loadSuite } from "../../src/eval/suite.ts";
import type { AgentRunner } from "../../src/eval/types.ts";
import { gitWorkspaces } from "../../src/eval/workspace.ts";

let tmp: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "hx-suite-"));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

async function sh(cwd: string, ...args: string[]): Promise<string> {
  const p = Bun.spawn(args, { cwd, stdout: "pipe", stderr: "pipe" });
  const out = await new Response(p.stdout).text();
  await p.exited;
  return out.trim();
}

function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/** repos/r (git, 1 commit) + evals/s com overlay de suíte e dois casos. */
async function fixture(): Promise<{ evals: string; repos: string }> {
  const repos = join(tmp, "repos");
  const r = join(repos, "r");
  write(join(r, "base.txt"), "base\n");
  write(join(r, "bug.txt"), "correto\n");
  await sh(r, "git", "init", "-q");
  await sh(r, "git", "add", "-A");
  await sh(r, "git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "init");
  const sha = await sh(r, "git", "rev-parse", "HEAD");
  const evals = join(tmp, "evals");
  const s = join(evals, "s");
  write(join(s, "overlay", "config.toml"), "suite\n");
  write(join(s, "overlay", "bug.txt"), "da suíte\n");
  for (const id of ["01-ui", "02-codigo"]) {
    write(join(s, id, "task.md"), `## Objetivo\n${id}\n`);
    write(join(s, id, "repo"), `r@${sha}\n`);
    write(join(s, id, "check.sh"), "exit 1\n");
  }
  write(join(s, "02-codigo", "no-ui"), "");
  write(join(s, "02-codigo", "overlay", "bug.txt"), "plantado\n");
  return { evals, repos };
}

describe("suíte: sobreposição e ui por caso", () => {
  it("E1.2: `no-ui` dentro do caso desliga o --ui só daquele caso", async () => {
    const { evals, repos } = await fixture();
    const suite = loadSuite(evals, "s");
    expect(suite.cases.map((c) => [c.id, c.ui])).toEqual([
      ["01-ui", true],
      ["02-codigo", false],
    ]);
    const seen: Record<string, boolean> = {};
    const agent: AgentRunner = async (task, _dir, { ui }) => {
      seen[task.includes("01-ui") ? "01" : "02"] = ui;
      return {
        outcome: "completed",
        failureClass: null,
        usdEquivalent: 0,
        tokens: 1,
        tokensCached: 0,
        inputTokens: 1,
        iterations: 1,
        tools: {},
        runId: null,
      };
    };
    const ws = gitWorkspaces(repos, suite.overlayDir, { nodeModules: "link" });
    await runSuite({ suite, repeat: 1, runAgent: agent, workspaces: ws });
    expect(seen).toEqual({ "01": true, "02": false });
  });

  it("E1.2: o overlay do caso vem depois do overlay da suíte (bug plantado vence)", async () => {
    const { evals, repos } = await fixture();
    const suite = loadSuite(evals, "s");
    const ws = gitWorkspaces(repos, suite.overlayDir, { nodeModules: "link" });
    const [c1, c2] = suite.cases;
    if (!c1 || !c2) throw new Error("fixture sem casos");
    const d1 = await ws.prepare(c1);
    const d2 = await ws.prepare(c2);
    try {
      expect(readFileSync(join(d1, "bug.txt"), "utf8")).toBe("da suíte\n");
      expect(readFileSync(join(d2, "bug.txt"), "utf8")).toBe("plantado\n");
      expect(readFileSync(join(d2, "config.toml"), "utf8")).toBe("suite\n");
      expect(readFileSync(join(d2, "base.txt"), "utf8")).toBe("base\n");
      // o bug plantado não aparece como diff para o agente: a sobreposição vai commitada
      expect(await sh(d2, "git", "status", "--porcelain")).toBe("");
      expect(await sh(d2, "git", "diff")).toBe("");
      // e o sha do caso continua sendo o pai, que é a base dos diffs dos oráculos
      const sha = await sh(join(repos, "r"), "git", "rev-parse", "HEAD");
      expect(await sh(d2, "git", "rev-parse", "HEAD~1")).toBe(sha);
      expect(await sh(d2, "git", "diff", "--name-only", sha)).toContain("bug.txt");
    } finally {
      await ws.dispose(d1);
      await ws.dispose(d2);
    }
  });
});
