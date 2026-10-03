// SPEC-0013 Q25: snapshot git sombra (--git-dir separado) e revert.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { revertSnapshot, takeSnapshot } from "../../src/kernel/snapshot.ts";

function git(cwd: string, ...args: string[]): string {
  const r = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString();
}

function repo(): string {
  const d = mkdtempSync(join(tmpdir(), "hx-snap-"));
  git(d, "init", "-q");
  git(d, "config", "user.email", "t@t");
  git(d, "config", "user.name", "t");
  writeFileSync(join(d, ".gitignore"), ".ai/runs/\n");
  writeFileSync(join(d, "a.txt"), "a1\n");
  writeFileSync(join(d, "b.txt"), "b1\n");
  git(d, "add", ".");
  git(d, "commit", "-qm", "base");
  writeFileSync(join(d, "a.txt"), "a2 não commitado\n"); // trabalho do usuário em andamento
  writeFileSync(join(d, "staged.txt"), "s\n");
  git(d, "add", "staged.txt");
  writeFileSync(join(d, "untracked.txt"), "u\n");
  return d;
}

function userView(d: string) {
  return {
    index: readFileSync(join(d, ".git", "index")).toString("base64"),
    refs: git(d, "for-each-ref"),
    head: git(d, "rev-parse", "HEAD"),
    stash: git(d, "stash", "list"),
    status: git(d, "status", "--porcelain"),
  };
}

test("Q25.1: snapshot não altera índice, refs nem git stash list do usuário", () => {
  const d = repo();
  const before = userView(d);
  const snap = takeSnapshot(d, join(d, ".ai", "runs", "r1", "snapshot.git"));
  expect(snap.commit).toMatch(/^[0-9a-f]{40}$/);
  expect(userView(d)).toEqual(before);
});

test("Q25.2: --revert restaura a árvore (diff vazio)", () => {
  const d = repo();
  const shadow = join(d, ".ai", "runs", "r1", "snapshot.git");
  takeSnapshot(d, shadow);
  const before = userView(d);
  // o run muta: edita, apaga, cria (inclusive em subpasta)
  writeFileSync(join(d, "a.txt"), "mexido pelo run\n");
  rmSync(join(d, "b.txt"));
  mkdirSync(join(d, "novo"), { recursive: true });
  writeFileSync(join(d, "novo", "c.txt"), "c\n");
  const reverted = revertSnapshot(d, shadow);
  expect(reverted.sort()).toEqual(["a.txt", "b.txt", "novo/c.txt"]);
  expect(readFileSync(join(d, "a.txt"), "utf8")).toBe("a2 não commitado\n");
  expect(existsSync(join(d, "novo", "c.txt"))).toBe(false);
  expect(userView(d)).toEqual(before);
  // diff vazio contra o snapshot
  expect(revertSnapshot(d, shadow)).toEqual([]);
});
