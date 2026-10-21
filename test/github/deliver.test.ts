// SPEC-0015 G1/G2/G3 (PR) e o critério "—" (gh ausente/não autenticado).
import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deliverAfterRun } from "../../src/cli-commands/github.ts";
import { openDraftPr } from "../../src/github/deliver.ts";
import { GithubError } from "../../src/github/gh.ts";
import { type PrWriterInput, normalizePrText, writeOrFallback } from "../../src/github/pr-text.ts";
import { type RunReport, loadRunReport, prBody, prTitle } from "../../src/github/report.ts";
import { fakeRunner, ghCalls, git, makeRepo, remoteRef } from "./fixtures.ts";

const GREEN: RunReport = {
  runId: "20261006T120000-abc123",
  outcome: "completed",
  validation: "test=ok, lint=ok",
  review: { status: "approved" },
  finalMessage: "| C1 | feito | src/x.ts:10 |",
};

const PR_URL = "https://github.invalid/o/r/pull/7";

async function refusal(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(GithubError);
    return (e as Error).message;
  }
  throw new Error("esperava recusa");
}

describe("SPEC-0015 G1: openDraftPr", () => {
  test("portões verdes: empurra a branch para o remoto e abre PR rascunho com o report no corpo", async () => {
    const repo = makeRepo({ branch: "feat/x", ahead: 2 });
    const { run, calls } = fakeRunner(repo.dir, (argv) =>
      argv[1] === "pr" ? { stdout: `${PR_URL}\n` } : undefined,
    );
    const pr = await openDraftPr({ run, report: GREEN, task: "## Objetivo\nCorrige o botão" });
    expect(pr).toEqual({
      url: PR_URL,
      branch: "feat/x",
      base: "main",
      commits: 2,
      draft: true,
      text: "fallback",
    });
    expect(remoteRef(repo.bare, "refs/heads/feat/x")).toBe(git(repo.dir, "rev-parse", "HEAD"));
    const [create] = ghCalls(calls, "gh", "pr", "create");
    expect(create?.argv).toContain("--draft");
    expect(
      create?.argv.slice(create.argv.indexOf("--base"), create.argv.indexOf("--base") + 4),
    ).toEqual(["--base", "main", "--head", "feat/x"]);
    expect(create?.argv[create.argv.indexOf("--title") + 1]).toBe("Corrige o botão");
    expect(create?.stdin).toContain("test=ok, lint=ok");
    expect(create?.stdin).toContain("| C1 | feito | src/x.ts:10 |");
    expect(create?.stdin).toContain("**Revisão:** approved");
  });

  const untouched = (repoBare: string, calls: { argv: string[] }[]) => {
    expect(remoteRef(repoBare, "refs/heads/feat/x")).toBeUndefined();
    expect(calls.some((c) => c.argv[1] === "push")).toBe(false);
    expect(ghCalls(calls, "gh", "pr")).toEqual([]);
  };

  test("portão vermelho (desfecho não entregue) recusa sem tocar o remoto", async () => {
    const repo = makeRepo({ branch: "feat/x" });
    const { run, calls } = fakeRunner(repo.dir);
    const msg = await refusal(
      openDraftPr({ run, report: { ...GREEN, outcome: "failed_validation" } }),
    );
    expect(msg).toContain("failed_validation");
    untouched(repo.bare, calls);
  });

  test("portão FALHOU no resumo recusa mesmo com desfecho completed", async () => {
    const repo = makeRepo({ branch: "feat/x" });
    const { run, calls } = fakeRunner(repo.dir);
    const msg = await refusal(
      openDraftPr({ run, report: { ...GREEN, validation: "test=FALHOU, lint=ok" } }),
    );
    expect(msg).toContain("portão vermelho");
    untouched(repo.bare, calls);
  });

  test("HEAD em main recusa sem tocar o remoto", async () => {
    const repo = makeRepo();
    const { run, calls } = fakeRunner(repo.dir);
    const msg = await refusal(openDraftPr({ run, report: GREEN }));
    expect(msg).toContain("main/master");
    expect(calls.some((c) => c.argv[1] === "push")).toBe(false);
    expect(ghCalls(calls, "gh", "pr")).toEqual([]);
  });

  test("HEAD em master também é recusado", async () => {
    const repo = makeRepo();
    git(repo.dir, "checkout", "-q", "-b", "master");
    const { run } = fakeRunner(repo.dir);
    expect(await refusal(openDraftPr({ run, report: GREEN }))).toContain("'master'");
  });

  test("sem commit à frente da base recusa sem tocar o remoto", async () => {
    const repo = makeRepo({ branch: "feat/x", ahead: 0 });
    const { run, calls } = fakeRunner(repo.dir);
    expect(await refusal(openDraftPr({ run, report: GREEN }))).toContain("nada a entregar");
    untouched(repo.bare, calls);
  });

  test("revalidação de portões vermelha recusa sem tocar o remoto", async () => {
    const repo = makeRepo({ branch: "feat/x" });
    const { run, calls } = fakeRunner(repo.dir);
    const gates = async () => ({ passed: false, summary: "test=FALHOU" });
    expect(await refusal(openDraftPr({ run, report: GREEN, gates }))).toContain("test=FALHOU");
    untouched(repo.bare, calls);
  });

  test("SPEC-0015 G3: PR de issue cita #12 (Refs) e usa o título da issue; Closes só com close", async () => {
    for (const close of [false, true]) {
      const repo = makeRepo({ branch: "fix/12" });
      const { run, calls } = fakeRunner(repo.dir, (argv) =>
        argv[1] === "pr" ? { stdout: PR_URL } : undefined,
      );
      await openDraftPr({
        run,
        report: GREEN,
        issue: { number: 12, close },
        issueTitle: "Botão quebra",
      });
      const [create] = ghCalls(calls, "gh", "pr", "create");
      expect(create?.argv[create.argv.indexOf("--title") + 1]).toBe("Botão quebra");
      expect(create?.stdin).toContain(close ? "Closes #12" : "Refs #12");
      expect(create?.stdin?.includes("Closes #12")).toBe(close);
    }
  });
});

describe("SPEC-0015: gh ausente ou não autenticado", () => {
  test("gh ausente → uma linha acionável, nada empurrado", async () => {
    const repo = makeRepo({ branch: "feat/x" });
    const { run, calls } = fakeRunner(repo.dir, () => ({ code: 127, stderr: "not found" }));
    const msg = await refusal(openDraftPr({ run, report: GREEN }));
    expect(msg).toContain("gh não encontrado");
    expect(msg).toContain("gh auth login");
    expect(msg.includes("\n")).toBe(false);
    expect(calls.some((c) => c.argv[1] === "push")).toBe(false);
  });

  test("gh não autenticado → uma linha com a dica `gh auth login`", async () => {
    const repo = makeRepo({ branch: "feat/x" });
    const { run } = fakeRunner(repo.dir, () => ({
      code: 1,
      stderr: "You are not logged into any GitHub hosts.\nRun gh auth login",
    }));
    const msg = await refusal(openDraftPr({ run, report: GREEN }));
    expect(msg).toContain("gh não autenticado");
    expect(msg.includes("\n")).toBe(false);
  });
});

describe("SPEC-0015 G2: report.json do run", () => {
  test("loadRunReport lê o report e a tarefa do events.jsonl entra no corpo e no título", async () => {
    const repo = makeRepo({ branch: "feat/x" });
    const runsDir = join(repo.dir, ".ai", "runs");
    const runDir = join(runsDir, GREEN.runId);
    mkdirSync(runDir, { recursive: true });
    writeFileSync(join(runDir, "report.json"), JSON.stringify(GREEN));
    writeFileSync(
      join(runDir, "events.jsonl"),
      `${JSON.stringify({ kind: "run_start", task: "Adiciona o endpoint /health" })}\n`,
    );
    const report = loadRunReport(runsDir, GREEN.runId);
    const { run, calls } = fakeRunner(repo.dir, (argv) =>
      argv[1] === "pr" ? { stdout: PR_URL } : undefined,
    );
    await openDraftPr({ run, report });
    const [create] = ghCalls(calls, "gh", "pr", "create");
    expect(create?.argv[create.argv.indexOf("--title") + 1]).toBe("Adiciona o endpoint /health");
    expect(create?.stdin).toContain("Adiciona o endpoint /health");
  });

  test("run sem report.json e runId inválido são erros de uma linha", () => {
    expect(() => loadRunReport("/tmp/nao-existe", "x1")).toThrow(GithubError);
    expect(() => loadRunReport("/tmp", "../etc")).toThrow(/runId inválido/);
  });

  test("prBody sem finalMessage omite a seção de critérios", () => {
    const body = prBody({ runId: "r", outcome: "completed", validation: "t=ok" });
    expect(body).toContain("t=ok");
    expect(body).not.toContain("Critérios e evidência");
    expect(prTitle({ runId: "r", outcome: "completed" }, { task: "## Goal\nResolve #12: x" })).toBe(
      "Resolve #12: x",
    );
  });
});

describe("SPEC-0015 G1: `hx run --pr` (deliverAfterRun)", () => {
  test("report do run verde abre o PR citando a issue; vermelho sai 1 sem empurrar", async () => {
    const repo = makeRepo({ branch: "fix/12" });
    const { run, calls } = fakeRunner(repo.dir, (argv) =>
      argv[1] === "pr" ? { stdout: PR_URL } : undefined,
    );
    const seed = {
      issue: { number: 12, title: "Botão quebra", body: "", labels: [] },
      ref: { number: 12, close: false },
      task: "## Goal\nResolve GitHub issue #12",
    };
    expect(await deliverAfterRun(GREEN, { cwd: repo.dir, task: seed.task, seed, run })).toBe(0);
    expect(ghCalls(calls, "gh", "pr", "create")[0]?.stdin).toContain("Refs #12");

    const red = makeRepo({ branch: "fix/12" });
    const other = fakeRunner(red.dir);
    const code = await deliverAfterRun(
      { ...GREEN, outcome: "halted_budget" },
      { cwd: red.dir, task: "t", run: other.run },
    );
    expect(code).toBe(1);
    expect(remoteRef(red.bare, "refs/heads/fix/12")).toBeUndefined();
  });
});

describe("ADR-0044 emenda 2026-10-21: texto do pr-writer", () => {
  test("openDraftPr com writer: título/corpo do escritor, fatos do git na entrada, Closes garantido", async () => {
    const repo = makeRepo({ branch: "feat/x", ahead: 2 });
    const { run, calls } = fakeRunner(repo.dir, (argv) =>
      argv[1] === "pr" ? { stdout: `${PR_URL}\n` } : undefined,
    );
    const seen: PrWriterInput[] = [];
    const pr = await openDraftPr({
      run,
      report: GREEN,
      task: "## Goal\nFix the button",
      issue: { number: 12, close: true },
      writer: async (input) => {
        seen.push(input);
        return { title: `fix(ui): ${"x".repeat(100)}`, body: "## Resumo\nCorrige." };
      },
    });
    expect(pr.text).toBe("writer");
    expect(seen[0]?.mode).toBe("pr");
    expect(seen[0]?.diffStat).toContain("f0.txt");
    expect(seen[0]?.commits).toContain("add f1.txt");
    expect(seen[0]?.recentSubjects).toContain("init");
    expect(seen[0]?.report).toContain("| C1 | feito | src/x.ts:10 |");
    const [create] = ghCalls(calls, "gh", "pr", "create");
    const title = create?.argv[create.argv.indexOf("--title") + 1] ?? "";
    expect(title.length).toBe(72);
    expect(title.startsWith("fix(ui): ")).toBe(true);
    expect(create?.stdin).toContain("## Resumo");
    expect(create?.stdin).toContain("Closes #12");
  });

  test("normalizePrText recusa título ou corpo vazio; writeOrFallback cai no fallback", async () => {
    expect(normalizePrText({ title: " ", body: "b" })).toBeUndefined();
    expect(normalizePrText({ title: "t", body: "" })).toBeUndefined();
    expect(
      normalizePrText({ title: "t\nsegunda", body: "b Refs #3" }, { number: 3, close: false }),
    ).toEqual({ title: "t", body: "b Refs #3" });
    const fb = { title: "F", body: "B" };
    const input = {
      mode: "pr" as const,
      report: "",
      diffStat: "",
      commits: "",
      recentSubjects: "",
    };
    expect(await writeOrFallback(async () => undefined, input, fb)).toMatchObject({
      text: fb,
      source: "fallback",
    });
    expect(await writeOrFallback(undefined, input, fb)).toMatchObject({ source: "fallback" });
  });
});
