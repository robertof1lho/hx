// SPEC-0014 R7 (D10): na partida do run, `wt-*` órfão de um run morto sai (e roda
// `git worktree prune`); o worktree de um run vivo nunca é tocado.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { addWorktree, git, sweepOrphanWorktrees } from "../../src/operations/worktree.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function repo(): Promise<string> {
  const d = mkdtempSync(join(tmpdir(), "hx-r7-"));
  dirs.push(d);
  writeFileSync(join(d, "a.txt"), "a\n");
  for (const args of [
    ["init", "-q"],
    ["add", "-A"],
    ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init"],
  ]) {
    expect((await git(d, args)).code).toBe(0);
  }
  return d;
}

const listed = async (root: string) =>
  (await git(root, ["worktree", "list", "--porcelain"])).stdout;

/** Um processo do hx que cria um worktree de filho e morre sem removê-lo (OOM, SIGKILL). */
async function orphanFromDeadRun(root: string): Promise<string> {
  const mod = resolve(import.meta.dir, "../../src/operations/worktree.ts");
  const script = join(mkdtempSync(join(tmpdir(), "hx-r7-script-")), "dead.ts");
  dirs.push(dirname(script));
  writeFileSync(
    script,
    `import { addWorktree } from ${JSON.stringify(mod)};
const wt = await addWorktree(${JSON.stringify(root)}, "filho");
console.log(wt.path);
process.exit(0); // sem remove(): o run morreu
`,
  );
  const p = Bun.spawn([process.execPath, script], { stdout: "pipe", stderr: "pipe" });
  const path = (await new Response(p.stdout).text()).trim();
  expect(await p.exited).toBe(0);
  return path;
}

test("R7: worktree órfão de run morto sai na partida; o de run vivo fica", async () => {
  const root = await repo();
  const orphan = await orphanFromDeadRun(root);
  const live = await addWorktree(root, "vivo");
  expect(existsSync(orphan)).toBe(true);
  expect(await listed(root)).toContain(orphan);

  const r = await sweepOrphanWorktrees(root);

  expect(r.pruned).toBe(true);
  expect(r.removed).toEqual([dirname(orphan)]);
  expect(existsSync(dirname(orphan))).toBe(false);
  expect(await listed(root)).not.toContain(orphan); // metadados podados
  // o run vivo (este processo) segue com o worktree intacto e registrado
  expect(existsSync(join(live.path, "a.txt"))).toBe(true);
  expect(await listed(root)).toContain(live.path);
  await live.remove();
});

test("R7: wt-* sem dono legível só sai depois do limite de idade", async () => {
  const root = await repo();
  const scratch = join(root, ".git", "hx-worktrees");
  mkdirSync(join(scratch, "wt-antigo"), { recursive: true });
  mkdirSync(join(scratch, "wt-recente"), { recursive: true });
  const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
  utimesSync(join(scratch, "wt-antigo"), old, old);
  mkdirSync(join(scratch, "outro"), { recursive: true }); // fora do padrão wt-*: não é nosso
  utimesSync(join(scratch, "outro"), old, old);

  const r = await sweepOrphanWorktrees(root);

  expect(r.removed).toEqual([join(scratch, "wt-antigo")]);
  expect(existsSync(join(scratch, "wt-recente"))).toBe(true);
  expect(existsSync(join(scratch, "outro"))).toBe(true);
});

test("R7: fora de um repo git a limpeza não faz nada e não lança", async () => {
  const d = mkdtempSync(join(tmpdir(), "hx-r7-nogit-"));
  dirs.push(d);
  expect(await sweepOrphanWorktrees(d)).toEqual({ removed: [], pruned: false });
});
