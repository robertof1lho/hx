// ADR-0044: a varredura remove só o worktree com branch integrada no alvo, limpo, sem trava,
// fora do checkout principal e sem run vivo; o resto fica listado com o motivo.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { worktreesCommand } from "../../src/cli-commands/worktrees.ts";
import { DEFAULT_INTEGRATE } from "../../src/config/sections.ts";
import { cleanMergedWorktrees, listWorktrees } from "../../src/operations/worktree-clean.ts";
import { git } from "../../src/operations/worktree.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const ID = ["-c", "user.name=t", "-c", "user.email=t@t"];

async function ok(cwd: string, args: string[]): Promise<string> {
  const r = await git(cwd, [...ID, ...args]);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/** Repo com `main` e worktrees em cada situação da varredura. */
async function scenario() {
  const base = mkdtempSync(join(tmpdir(), "hx-wtclean-"));
  dirs.push(base);
  const main = join(base, "main");
  await ok(base, ["init", "-q", "-b", "main", main]);
  writeFileSync(join(main, "a.txt"), "a\n");
  writeFileSync(join(main, ".gitignore"), ".ai/runs/\nnode_modules/\n");
  await ok(main, ["add", "-A"]);
  await ok(main, ["commit", "-qm", "init"]);
  const wt = (name: string) => join(base, name);
  /** Worktree com branch e um commit próprio; `merge` o leva ao main com --no-ff. */
  const feature = async (name: string, merge: boolean) => {
    await ok(main, ["worktree", "add", "-q", "-b", name, wt(name), "main"]);
    writeFileSync(join(wt(name), `${name}.txt`), `${name}\n`);
    await ok(wt(name), ["add", "-A"]);
    await ok(wt(name), ["commit", "-qm", name]);
    if (merge) await ok(main, ["merge", "-q", "--no-ff", "--no-edit", name]);
  };
  await feature("merged", true);
  await feature("locked", true);
  await ok(main, ["worktree", "lock", wt("locked")]);
  await feature("dirty", true);
  writeFileSync(join(wt("dirty"), "novo.txt"), "x\n");
  await feature("busy", true);
  await feature("open", false);
  await ok(main, ["worktree", "add", "-q", "-b", "fresh", wt("fresh"), "main"]); // sem commit próprio
  await ok(main, ["worktree", "add", "-q", "--detach", wt("detached"), "main"]);
  return { main, wt };
}

const reasonOf = (r: Awaited<ReturnType<typeof cleanMergedWorktrees>>, path: string) =>
  r.skipped.find((s) => s.path === path)?.reason;

test("I3: sai só o integrado, limpo, sem trava, fora do principal e sem run vivo", async () => {
  const { main, wt } = await scenario();
  const r = await cleanMergedWorktrees(main, {
    target: "main",
    targetRef: "refs/heads/main",
    inUse: (p) => p === wt("busy"),
  });

  expect(r.removed).toEqual([{ path: wt("merged"), branch: "merged" }]);
  expect(existsSync(wt("merged"))).toBe(false);
  expect(
    (await git(main, ["rev-parse", "--verify", "--quiet", "refs/heads/merged"])).code,
  ).not.toBe(0);
  expect(reasonOf(r, main)).toBe("main_checkout");
  expect(reasonOf(r, wt("locked"))).toBe("locked");
  expect(reasonOf(r, wt("dirty"))).toBe("dirty");
  expect(reasonOf(r, wt("busy"))).toBe("in_use");
  expect(reasonOf(r, wt("open"))).toBe("unmerged");
  expect(reasonOf(r, wt("fresh"))).toBe("unmerged"); // recém-criada: nada integrado ainda
  expect(reasonOf(r, wt("detached"))).toBe("detached");
  for (const name of ["locked", "dirty", "busy", "open", "fresh", "detached"])
    expect(existsSync(wt(name))).toBe(true);
  expect(existsSync(join(wt("dirty"), "novo.txt"))).toBe(true); // nunca --force
  expect(r.branchErrors).toEqual([]);
});

test("I3: --dry-run lista o que sairia e não muda nada", async () => {
  const { main, wt } = await scenario();
  const before = await listWorktrees(main);
  const branches = await ok(main, ["branch", "--list"]);
  const lines: string[] = [];
  const code = await worktreesCommand(
    ["clean", "--dry-run"],
    { projectRoot: main, integrate: { ...DEFAULT_INTEGRATE } },
    { inUse: () => false, log: (l) => lines.push(l) },
  );

  expect(code).toBe(0);
  expect(lines.join("\n")).toContain("seriam removidos (--dry-run)");
  expect(lines.join("\n")).toContain(`${wt("merged")} (merged)`);
  expect(lines.join("\n")).toContain(`${wt("locked")} (locked): travado`);
  expect(await listWorktrees(main)).toEqual(before);
  expect(await ok(main, ["branch", "--list"])).toBe(branches);
  expect(existsSync(wt("merged"))).toBe(true);
});

test("hx worktrees clean remove o integrado e recusa subcomando desconhecido", async () => {
  const { main, wt } = await scenario();
  const cfg = { projectRoot: main, integrate: { ...DEFAULT_INTEGRATE } };
  expect(await worktreesCommand(["limpa"], cfg, { log: () => {} })).toBe(2);
  const lines: string[] = [];
  const code = await worktreesCommand(["clean"], cfg, {
    inUse: () => false,
    log: (l) => lines.push(l),
  });
  expect(code).toBe(0);
  expect(existsSync(wt("merged"))).toBe(false);
  expect(existsSync(wt("busy"))).toBe(false); // sem run vivo, o integrado limpo sai
  expect(existsSync(wt("dirty"))).toBe(true);
  expect(lines.join("\n")).toContain("mudanças não commitadas");
});
