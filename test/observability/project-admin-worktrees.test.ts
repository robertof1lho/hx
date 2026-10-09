// Esquecer um projeto esconde também os worktrees git dele que vivem fora da raiz (ADR-0039).
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forgetProject, readHidden, showProject } from "../../src/observability/project-admin.ts";
import { readRunIndex, runIndexPath } from "../../src/observability/run-index.ts";

const tmp = (p: string): string => mkdtempSync(join(tmpdir(), p));

function start(home: string, runId: string, projectRoot: string, startedAt: string): void {
  mkdirSync(join(home, "runs"), { recursive: true });
  const rec = {
    v: 1,
    event: "start",
    runId,
    projectRoot,
    runDir: join(projectRoot, ".ai", "runs", runId),
    mode: "agentic",
    task: "t",
    startedAt,
  };
  writeFileSync(runIndexPath(home), `${JSON.stringify(rec)}\n`, { flag: "a" });
}

function finishedRun(root: string, id: string): string {
  const dir = join(root, ".ai", "runs", id);
  mkdirSync(join(dir, "snapshot"), { recursive: true });
  writeFileSync(join(dir, "report.json"), JSON.stringify({ outcome: "completed" }));
  return dir;
}

function run(cwd: string, ...args: string[]): void {
  const r = Bun.spawnSync(["git", ...args], { cwd, stdout: "ignore", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(r.stderr.toString());
}

function repoWithWorktree(): { proj: string; wt: string } {
  const proj = tmp("hx-pw-proj-");
  run(proj, "init", "-q");
  run(proj, "config", "user.email", "t@t");
  run(proj, "config", "user.name", "t");
  writeFileSync(join(proj, "a.txt"), "x");
  run(proj, "add", ".");
  run(proj, "commit", "-qm", "c");
  const wt = join(tmp("hx-pw-wt-"), "feat");
  run(proj, "worktree", "add", "-q", wt, "-b", "feat");
  return { proj, wt };
}

test("esquecer esconde também o worktree fora da raiz; show traz os dois de volta", async () => {
  const home = tmp("hx-pw-home-");
  const { proj, wt } = repoWithWorktree();
  start(home, "r1", proj, "2026-10-08T10:00:00.000Z");
  start(home, "r2", wt, "2026-10-08T10:01:00.000Z");
  start(home, "r3", "/outro", "2026-10-08T10:02:00.000Z");

  const r = await forgetProject(proj, {}, { home });
  expect(r.ok).toBe(true);
  expect(readRunIndex(home).map((x) => x.runId)).toEqual(["r3"]);
  const roots = readHidden(home).map((h) => h.root);
  expect(roots).toContain(proj);
  expect(roots.some((x) => x.endsWith("/feat"))).toBe(true);

  expect(showProject(proj, { home }).ok).toBe(true);
  expect(readHidden(home)).toEqual([]);
  expect(
    readRunIndex(home)
      .map((x) => x.runId)
      .sort(),
  ).toEqual(["r1", "r2", "r3"]);
});

test("esquecer um worktree ligado não esconde o projeto principal", async () => {
  const home = tmp("hx-pw-home-");
  const { proj, wt } = repoWithWorktree();
  start(home, "r1", proj, "2026-10-08T10:00:00.000Z");
  start(home, "r2", wt, "2026-10-08T10:01:00.000Z");
  await forgetProject(wt, {}, { home });
  expect(readRunIndex(home).map((x) => x.runId)).toEqual(["r1"]);
});

test("--runs apaga os runs do worktree fora da raiz e o esconde; raiz sumida mantém o comportamento antigo", async () => {
  const home = tmp("hx-pw-home-");
  const { proj, wt } = repoWithWorktree();
  const d = finishedRun(wt, "20261008T100200-cccccc");
  start(home, "20261008T100200-cccccc", wt, "2026-10-08T10:02:00.000Z");
  const r = await forgetProject(proj, { deleteRuns: true }, { home });
  expect(r.ok).toBe(true);
  expect(existsSync(d)).toBe(false);
  expect(readHidden(home).some((h) => h.root.endsWith("/feat"))).toBe(true);

  const gone = join(tmp("hx-pw-gone-"), "sumiu");
  const r2 = await forgetProject(gone, {}, { home });
  expect(r2.ok).toBe(true);
  expect(readHidden(home).map((h) => h.root)).toContain(gone);
});
