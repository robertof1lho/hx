// `hx projects rm|show` (esquecer/mostrar um projeto no observatório e, com --runs, apagar os runs
// dele): só `.ai/runs/<id>` sai do disco; o código, o `.git` e a wiki do projeto nunca.
import { afterAll, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { procStartOf } from "../../src/kernel/pause.ts";
import {
  forgetProject,
  hiddenListPath,
  readHidden,
  showProject,
} from "../../src/observability/project-admin.ts";
import { readRunIndex, runIndexPath } from "../../src/observability/run-index.ts";

const tmp = (p: string): string => mkdtempSync(join(tmpdir(), p));
const LINUX = existsSync("/proc/self/stat");
const kills: number[] = [];
afterAll(() => {
  for (const pid of kills) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // já saiu
    }
  }
});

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

/** Run terminado (report.json): sai sem --force. */
function finishedRun(root: string, id: string): string {
  const dir = join(root, ".ai", "runs", id);
  mkdirSync(join(dir, "snapshot"), { recursive: true });
  writeFileSync(join(dir, "report.json"), JSON.stringify({ outcome: "completed" }));
  return dir;
}

function git(cwd: string, ...args: string[]): void {
  const r = Bun.spawnSync(["git", ...args], { cwd, stdout: "ignore", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(r.stderr.toString());
}

test("esquecer esconde o projeto do registro; um run mais novo o traz de volta", () => {
  const home = tmp("hx-pa-home-");
  const proj = tmp("hx-pa-proj-");
  start(home, "r1", proj, "2026-10-08T10:00:00.000Z");
  start(home, "r2", "/outro", "2026-10-08T10:01:00.000Z");
  start(home, "r3", join(proj, ".claude", "worktrees", "wt"), "2026-10-08T10:02:00.000Z");

  return forgetProject(proj, {}, { home }).then((r) => {
    expect(r.ok).toBe(true);
    expect(r.message).toContain("esquecido");
    expect(r.message).toContain("ficam no disco");
    // o projeto e os worktrees dentro dele somem; o resto fica
    expect(readRunIndex(home).map((x) => x.runId)).toEqual(["r2"]);
    // quem localiza a pasta de um run ainda acha o run esquecido
    expect(readRunIndex(home, { includeForgotten: true }).map((x) => x.runId)).toContain("r1");
    const last = readFileSync(runIndexPath(home), "utf8").trim().split("\n").at(-1) as string;
    expect(JSON.parse(last)).toMatchObject({ v: 1, event: "project_forgotten", projectRoot: proj });
    expect(readHidden(home).map((h) => h.root)).toEqual([proj]);

    start(home, "r4", proj, "2099-01-01T00:00:00.000Z");
    expect(readRunIndex(home).map((x) => x.runId)).toEqual(["r4", "r3", "r2", "r1"]);
  });
});

test("hx projects show desfaz o esquecimento e tira o projeto da lista de ocultos", async () => {
  const home = tmp("hx-pa-home-");
  const proj = tmp("hx-pa-proj-");
  start(home, "r1", proj, "2026-10-08T10:00:00.000Z");
  expect((await forgetProject(proj, {}, { home })).ok).toBe(true);
  expect(readRunIndex(home)).toEqual([]);
  const s = showProject(proj, { home });
  expect(s.ok).toBe(true);
  expect(readRunIndex(home).map((x) => x.runId)).toEqual(["r1"]);
  expect(readHidden(home)).toEqual([]);
  // mostrar o que não está oculto não é erro, e repetir o esquecimento não duplica a lista
  expect(showProject(proj, { home }).ok).toBe(true);
  await forgetProject(proj, {}, { home });
  await forgetProject(proj, {}, { home });
  expect(readHidden(home).map((h) => h.root)).toEqual([proj]);
  expect(JSON.parse(readFileSync(hiddenListPath(home), "utf8"))).toMatchObject({ v: 1 });
});

test("--runs apaga só .ai/runs/<id> do projeto e dos worktrees: código, .git e wiki ficam", async () => {
  const home = tmp("hx-pa-home-");
  const proj = tmp("hx-pa-proj-");
  git(proj, "init", "-q");
  git(proj, "config", "user.email", "t@t");
  git(proj, "config", "user.name", "t");
  writeFileSync(join(proj, "main.ts"), "codigo");
  mkdirSync(join(proj, "docs"));
  writeFileSync(join(proj, "docs", "index.md"), "wiki");
  writeFileSync(join(proj, ".gitignore"), ".ai/runs/\n");
  git(proj, "add", ".");
  git(proj, "commit", "-qm", "c");
  const wt = join(tmp("hx-pa-wt-"), "feat");
  git(proj, "worktree", "add", "-q", wt, "-b", "feat");
  const a = finishedRun(proj, "20261008T100000-aaaaaa");
  const b = finishedRun(proj, "20261008T100100-bbbbbb");
  const c = finishedRun(wt, "20261008T100200-cccccc");
  writeFileSync(join(proj, ".ai", "runs", "solto.jsonl"), "x"); // arquivo, não pasta de run
  start(home, "20261008T100000-aaaaaa", proj, "2026-10-08T10:00:00.000Z");
  start(home, "20261008T100200-cccccc", wt, "2026-10-08T10:02:00.000Z");
  const gitHead = readFileSync(join(proj, ".git", "HEAD"), "utf8");

  const r = await forgetProject(proj, { deleteRuns: true }, { home });
  expect(r.ok).toBe(true);
  expect(r.deleted).toBe(3);
  expect(r.refused).toBe(0);
  expect(r.message).toContain("3 runs apagados");
  for (const d of [a, b, c]) expect(existsSync(d)).toBe(false);
  expect(readFileSync(join(proj, "main.ts"), "utf8")).toBe("codigo");
  expect(readFileSync(join(proj, "docs", "index.md"), "utf8")).toBe("wiki");
  expect(readFileSync(join(proj, ".git", "HEAD"), "utf8")).toBe(gitHead);
  expect(existsSync(join(wt, ".git"))).toBe(true);
  expect(existsSync(join(proj, ".ai", "runs", "solto.jsonl"))).toBe(true);
  expect(readdirSync(join(proj, ".ai", "runs"))).toEqual(["solto.jsonl"]);
  expect(readRunIndex(home, { includeForgotten: true })).toEqual([]);
  expect(readHidden(home).map((h) => h.root)).toEqual([proj, wt]);
});

test.skipIf(!LINUX)(
  "--runs recusa run vivo sem --force: nada é esquecido e o run fica",
  async () => {
    const home = tmp("hx-pa-home-");
    const proj = tmp("hx-pa-proj-");
    const id = "20261008T120000-dddddd";
    const live = join(proj, ".ai", "runs", id);
    mkdirSync(live, { recursive: true });
    const proc = Bun.spawn(["sh", "-c", "sleep 30", id], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
    kills.push(proc.pid);
    writeFileSync(
      join(live, "process.json"),
      JSON.stringify({ pid: proc.pid, procStart: procStartOf(proc.pid) }),
    );
    const done = finishedRun(proj, "20261008T110000-eeeeee");
    start(home, id, proj, "2026-10-08T12:00:00.000Z");

    const r = await forgetProject(proj, { deleteRuns: true }, { home });
    expect(r.ok).toBe(false);
    expect(r.deleted).toBe(1);
    expect(r.refused).toBe(1);
    expect(r.message).toContain("1 recusado");
    expect(r.message).toContain("--force");
    expect(existsSync(live)).toBe(true);
    expect(existsSync(done)).toBe(false);
    expect(readRunIndex(home).map((x) => x.runId)).toEqual([id]);
    expect(readHidden(home)).toEqual([]);
  },
  15_000,
);

test("caminho relativo, raiz vazia ou /: recusado sem tocar em nada", async () => {
  const home = tmp("hx-pa-home-");
  expect((await forgetProject("", {}, { home })).ok).toBe(false);
  expect((await forgetProject("/", { deleteRuns: true }, { home })).ok).toBe(false);
  expect(showProject("", { home }).ok).toBe(false);
  expect(existsSync(runIndexPath(home))).toBe(false);
});

test("--runs num projeto que não existe mais: recusa (não há o que apagar)", async () => {
  const home = tmp("hx-pa-home-");
  const r = await forgetProject(join(tmp("hx-pa-x-"), "sumiu"), { deleteRuns: true }, { home });
  expect(r.ok).toBe(false);
  expect(r.message).toContain("não existe");
});
