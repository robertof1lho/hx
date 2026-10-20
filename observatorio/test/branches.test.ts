import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMergedCache, mergedVia } from "../src/sources/branches.ts";
import { type GitRunner, listRuns, parseWorktrees, realGit } from "../src/sources/runs.ts";

function sh(cwd: string, ...args: string[]): void {
  const r = Bun.spawnSync(
    ["git", "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main", ...args],
    { cwd, stdout: "pipe", stderr: "pipe" },
  );
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
}

function mkRun(root: string, id: string, ts: number): void {
  const dir = join(root, ".ai", "runs", id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "events.jsonl"), `${JSON.stringify({ kind: "run_start", ts, task: id })}\n`);
}

describe("listRuns: branch integrada no checkout principal", () => {
  test("repositório real com dois worktrees: integrado, em aberto e o principal", () => {
    const base = mkdtempSync(join(tmpdir(), "obs-br-"));
    try {
      const main = join(base, "proj");
      mkdirSync(main);
      sh(main, "init", "-q");
      writeFileSync(join(main, "a.txt"), "a\n");
      sh(main, "add", "a.txt");
      sh(main, "commit", "-q", "-m", "a");
      // feat/feita: um commit, depois integrado na main (merge --no-ff).
      sh(main, "worktree", "add", "-q", "-b", "feat/feita", join(base, "proj-feita"));
      writeFileSync(join(base, "proj-feita", "b.txt"), "b\n");
      sh(join(base, "proj-feita"), "add", "b.txt");
      sh(join(base, "proj-feita"), "commit", "-q", "-m", "b");
      sh(main, "merge", "-q", "--no-ff", "-m", "merge feita", "feat/feita");
      // feat/aberta: um commit que a main não tem.
      sh(main, "worktree", "add", "-q", "-b", "feat/aberta", join(base, "proj-aberta"));
      writeFileSync(join(base, "proj-aberta", "c.txt"), "c\n");
      sh(join(base, "proj-aberta"), "add", "c.txt");
      sh(join(base, "proj-aberta"), "commit", "-q", "-m", "c");

      mkRun(main, "20261004T100000-aaaaaa", 1791108000);
      mkRun(join(base, "proj-feita"), "20261004T110000-bbbbbb", 1791111600);
      mkRun(join(base, "proj-aberta"), "20261004T120000-cccccc", 1791115200);

      const runs = listRuns(main, realGit, undefined, createMergedCache(realGit));
      expect(runs.map((r) => [r.runId, r.worktree, r.branch, r.mainCheckout, r.branchMerged])).toEqual([
        ["20261004T120000-cccccc", "proj-aberta", "feat/aberta", false, false],
        ["20261004T110000-bbbbbb", "proj-feita", "feat/feita", false, true],
        ["20261004T100000-aaaaaa", "proj", "main", true, null],
      ]);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("cache: um par de shas consulta o git uma vez; HEAD destacado fica null", () => {
    const porcelain =
      "worktree /r\nHEAD aaaa1111\nbranch refs/heads/main\n\n" +
      "worktree /r-f\nHEAD bbbb2222\nbranch refs/heads/feat/f\n\n" +
      "worktree /r-d\nHEAD cccc3333\ndetached\n";
    expect(parseWorktrees(porcelain).map((w) => w.head)).toEqual(["aaaa1111", "bbbb2222", "cccc3333"]);
    const calls: string[][] = [];
    const git: GitRunner = (cmd) => {
      calls.push(cmd);
      return "";
    };
    const check = createMergedCache(git);
    expect(check("/r", "bbbb2222", "aaaa1111")).toBe(true);
    expect(check("/r", "bbbb2222", "aaaa1111")).toBe(true);
    expect(calls).toEqual([["git", "-C", "/r", "merge-base", "--is-ancestor", "bbbb2222", "aaaa1111"]]);
    // Mesma ponta que a base: integrada sem consultar o git; sha inválido: null.
    expect(mergedVia(git)("/r", "aaaa1111", "aaaa1111")).toBe(true);
    expect(mergedVia(git)("/r", "--help", "aaaa1111")).toBeNull();
    expect(calls.length).toBe(1);
    // git que falha (código ≠ 0): não integrada.
    expect(mergedVia(() => null)("/r", "bbbb2222", "aaaa1111")).toBe(false);
  });
});
