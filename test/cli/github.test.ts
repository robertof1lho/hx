// SPEC-0015 G1–G4 pelo CLI: `gh` falso no PATH e remoto bare local (nada toca o GitHub).
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeGhBin, git, makeRepo, remoteRef } from "../github/fixtures.ts";

const CLI = join(import.meta.dir, "..", "..", "src", "cli.ts");
const BUN = process.execPath;
const RUN_ID = "20261006T120000-abc123";

function which(bin: string): string {
  const p = Bun.spawnSync(["sh", "-c", `command -v ${bin}`], { stdout: "pipe" });
  return p.stdout.toString().trim();
}

/** Projeto hx (config com portão `true`) numa branch com um commit à frente de main. */
function project(
  report: Record<string, unknown> = { runId: RUN_ID, outcome: "completed", validation: "ok=ok" },
) {
  const repo = makeRepo({ branch: "feat/x", ahead: 0 });
  writeFileSync(
    join(repo.dir, "config.toml"),
    '[models]\nmain = "m"\n[operations]\nbackend = "local"\n[validation]\n[[validation.gates]]\nname = "ok"\ncmd = "true"\n',
  );
  writeFileSync(join(repo.dir, ".gitignore"), ".ai/runs/\n");
  git(repo.dir, "add", "-A");
  git(repo.dir, "commit", "-q", "-m", "config");
  const runDir = join(repo.dir, ".ai", "runs", RUN_ID);
  mkdirSync(runDir, { recursive: true });
  writeFileSync(join(runDir, "report.json"), JSON.stringify(report));
  return repo;
}

function hx(cwd: string, args: string[], env: Record<string, string | undefined>) {
  const p = Bun.spawnSync([BUN, CLI, ...args], {
    cwd,
    env: { ...process.env, GIT_DIR: undefined, GIT_WORK_TREE: undefined, ...env },
    stdout: "pipe",
    stderr: "pipe",
    timeout: 60_000,
  });
  return { code: p.exitCode, stdout: p.stdout.toString(), stderr: p.stderr.toString() };
}

/** PATH isolado: git, o shell do gh falso e o gh falso (ou nenhum gh — nunca o real). */
function pathWith(ghBin?: string): string {
  const only = mkdtempSync(join(tmpdir(), "hx-path-"));
  for (const bin of ["git", "bash", "env", "sh"]) symlinkSync(which(bin), join(only, bin));
  return [ghBin, only].filter(Boolean).join(":");
}

describe("SPEC-0015 pelo CLI", () => {
  test("G2: `hx pr <runId>` empurra a branch para o remoto local e abre PR rascunho pelo gh", () => {
    const repo = project();
    const gh = fakeGhBin();
    const r = hx(repo.dir, ["pr", RUN_ID], { PATH: pathWith(gh.bin), FAKE_GH_LOG: gh.log });
    expect(r.stderr).toBe("");
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("https://github.invalid/o/r/pull/99");
    expect(remoteRef(repo.bare, "refs/heads/feat/x")).toBe(git(repo.dir, "rev-parse", "HEAD"));
    const log = readFileSync(gh.log, "utf8");
    expect(log).toContain("ARGV pr create --draft --base main --head feat/x");
    expect(log).toContain("BODY - **Portões:** ok=ok");
  });

  test("G2: `hx pr` de run com portão vermelho recusa e não empurra", () => {
    const repo = project({ runId: RUN_ID, outcome: "failed_validation" });
    const gh = fakeGhBin();
    const r = hx(repo.dir, ["pr", RUN_ID], { PATH: pathWith(gh.bin), FAKE_GH_LOG: gh.log });
    expect(r.code).toBe(1);
    expect(r.stderr.trim().split("\n")).toHaveLength(1);
    expect(remoteRef(repo.bare, "refs/heads/feat/x")).toBeUndefined();
  });

  test("`hx pr` sem gh no PATH → uma linha acionável, exit ≠ 0", () => {
    const repo = project();
    const r = hx(repo.dir, ["pr", RUN_ID], { PATH: pathWith() });
    expect(r.code).not.toBe(0);
    expect(r.stderr.trim().split("\n")).toHaveLength(1);
    expect(r.stderr).toContain("gh não encontrado");
  });

  test("G3: `hx run --issue 12` com gh não autenticado falha numa linha antes de criar run", () => {
    const repo = project();
    const gh = fakeGhBin();
    const r = hx(repo.dir, ["run", "--issue", "12", "--pr"], {
      PATH: pathWith(gh.bin),
      FAKE_GH_LOG: gh.log,
      FAKE_GH_AUTH: "fail",
    });
    expect(r.code).toBe(1);
    expect(r.stderr.trim().split("\n")).toHaveLength(1);
    expect(r.stderr).toContain("gh auth login");
    expect(readFileSync(gh.log, "utf8")).not.toContain("issue view");
  });

  test("G3: `hx run --issue abc` é erro de uso de uma linha", () => {
    const repo = project();
    const r = hx(repo.dir, ["run", "--issue", "abc"], { PATH: pathWith() });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("--issue espera o número");
  });

  test("G4: `hx fix-ci` sem --pr/--branch é uso (2); sem gh é uma linha (≠ 0)", () => {
    const repo = project();
    expect(hx(repo.dir, ["fix-ci"], { PATH: pathWith() }).code).toBe(2);
    expect(
      hx(repo.dir, ["fix-ci", "--branch", "feat/x", "--max-attempts", "0"], { PATH: pathWith() })
        .code,
    ).toBe(2);
    const r = hx(repo.dir, ["fix-ci", "--branch", "feat/x"], { PATH: pathWith() });
    expect(r.code).toBe(1);
    expect(r.stderr.trim().split("\n")).toHaveLength(1);
    expect(r.stderr).toContain("gh não encontrado");
  });
});
