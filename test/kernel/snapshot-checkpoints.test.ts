// SPEC-0015 C1 (D10): checkpoints por fase no snapshot sombra e revert a um checkpoint.
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkpointSnapshot,
  listCheckpoints,
  revertSnapshot,
  sealSnapshot,
  takeSnapshot,
} from "../../src/kernel/snapshot.ts";

const CLI = join(import.meta.dir, "..", "..", "src", "cli.ts");

function git(cwd: string, ...args: string[]): string {
  const r = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString();
}

function repo(): string {
  const d = mkdtempSync(join(tmpdir(), "hx-cp-"));
  git(d, "init", "-q");
  git(d, "config", "user.email", "t@t");
  git(d, "config", "user.name", "t");
  writeFileSync(join(d, ".gitignore"), ".ai/runs/\n");
  writeFileSync(join(d, "a.txt"), "a0\n");
  writeFileSync(join(d, "keep.txt"), "k0\n");
  git(d, "add", ".");
  git(d, "commit", "-qm", "base");
  return d;
}

const read = (d: string, f: string) => readFileSync(join(d, f), "utf8");

/** Run de 2 fases: IMPLEMENT muda a.txt e cria b.txt; CORRECT muda a.txt de novo e cria c.txt. */
function twoPhaseRun(d: string, runId = "r1"): string {
  const shadow = join(d, ".ai", "runs", runId, "snapshot.git");
  takeSnapshot(d, shadow);
  writeFileSync(join(d, "a.txt"), "a1\n");
  writeFileSync(join(d, "b.txt"), "b1\n");
  checkpointSnapshot(d, shadow, "IMPLEMENT");
  writeFileSync(join(d, "a.txt"), "a2\n");
  writeFileSync(join(d, "c.txt"), "c2\n");
  checkpointSnapshot(d, shadow, "CORRECT");
  sealSnapshot(d, shadow);
  return shadow;
}

test("C1: cada fase concluída grava refs/hx/cp/<n>-<fase>; a lista traz n, fase, hora e caminhos", () => {
  const d = repo();
  const shadow = twoPhaseRun(d);
  const cps = listCheckpoints(d, shadow);
  expect(cps.map((c) => [c.n, c.phase, c.changed])).toEqual([
    [1, "IMPLEMENT", 2],
    [2, "CORRECT", 2],
  ]);
  for (const c of cps) expect(c.time).toBeGreaterThan(1_600_000_000);
  const refs = Bun.spawnSync(["git", "for-each-ref", "--format=%(refname)", "refs/hx/cp/"], {
    env: { ...process.env, GIT_DIR: shadow },
    stdout: "pipe",
  }).stdout.toString();
  expect(refs.trim().split("\n")).toEqual(["refs/hx/cp/1-IMPLEMENT", "refs/hx/cp/2-CORRECT"]);
});

test("C1: --to 1 volta ao checkpoint 1 tocando só o que mudou depois dele", () => {
  const d = repo();
  const shadow = twoPhaseRun(d);
  const plan = revertSnapshot(d, shadow, { to: 1 });
  expect(plan.conflicts).toEqual([]);
  expect(plan.reverted.sort()).toEqual(["a.txt", "c.txt"]);
  expect(read(d, "a.txt")).toBe("a1\n");
  expect(read(d, "b.txt")).toBe("b1\n"); // criado antes do checkpoint 1: fica
  expect(existsSync(join(d, "c.txt"))).toBe(false); // criado depois: sai
  expect(read(d, "keep.txt")).toBe("k0\n");
});

test("C1: --to recusa caminho editado fora do run (preservado como conflito)", () => {
  const d = repo();
  const shadow = twoPhaseRun(d);
  writeFileSync(join(d, "c.txt"), "editado pelo usuário\n");
  const plan = revertSnapshot(d, shadow, { to: 1 });
  expect(plan.conflicts).toEqual(["c.txt"]);
  expect(plan.reverted).toEqual(["a.txt"]);
  expect(read(d, "c.txt")).toBe("editado pelo usuário\n");
});

test("C1: --to com dry-run não escreve; checkpoint inexistente e run sem selo são recusados", () => {
  const d = repo();
  const shadow = twoPhaseRun(d);
  const plan = revertSnapshot(d, shadow, { to: 1, dryRun: true });
  expect(plan.reverted.sort()).toEqual(["a.txt", "c.txt"]);
  expect(read(d, "a.txt")).toBe("a2\n");
  expect(() => revertSnapshot(d, shadow, { to: 9 })).toThrow(/checkpoint 9/);

  const d2 = repo();
  const open = join(d2, ".ai", "runs", "r2", "snapshot.git");
  takeSnapshot(d2, open);
  checkpointSnapshot(d2, open, "IMPLEMENT");
  expect(() => revertSnapshot(d2, open, { to: 1 })).toThrow(/selo/);
});

test("C1: CLI — hx checkpoints lista e hx run --revert --to restaura", () => {
  const d = repo();
  writeFileSync(join(d, "config.toml"), '[operations]\nbackend = "local"\n');
  git(d, "add", "config.toml");
  git(d, "commit", "-qm", "cfg");
  twoPhaseRun(d, "cli1");
  const list = Bun.spawnSync([process.execPath, CLI, "checkpoints", "cli1", "--root", d], {
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(list.exitCode).toBe(0);
  const lines = list.stdout.toString().trim().split("\n");
  expect(lines).toHaveLength(2);
  expect(lines[0]).toMatch(/^1\tIMPLEMENT\t\d{4}-\d\d-\d\dT.*\t2 caminho/);
  expect(lines[1]).toMatch(/^2\tCORRECT\t/);

  const json = Bun.spawnSync(
    [process.execPath, CLI, "checkpoints", "cli1", "--json", "--root", d],
    { stdout: "pipe" },
  );
  expect(JSON.parse(json.stdout.toString()).map((c: { n: number }) => c.n)).toEqual([1, 2]);

  const bad = Bun.spawnSync(
    [process.execPath, CLI, "run", "--revert", "cli1", "--to", "zero", "--root", d],
    { stdout: "pipe", stderr: "pipe" },
  );
  expect(bad.exitCode).toBe(2);

  const rev = Bun.spawnSync(
    [process.execPath, CLI, "run", "--revert", "cli1", "--to", "1", "--root", d],
    { stdout: "pipe", stderr: "pipe" },
  );
  expect(rev.exitCode).toBe(0);
  expect(rev.stdout.toString()).toContain("a.txt");
  expect(read(d, "a.txt")).toBe("a1\n");
  expect(existsSync(join(d, "c.txt"))).toBe(false);
});
