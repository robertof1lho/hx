// SPEC-0015 G4: laço de correção da CI com `gh` falso, workflow falso e remoto bare local.
import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { type CiResult, ciTask, fixCi } from "../../src/github/fix-ci.ts";
import { commitFile, fakeRunner, ghCalls, git, makeRepo, remoteRef } from "./fixtures.ts";

const LOG = "test/x.test.ts:3 expected 1, received 2";

/** gh falso: lista com um run falho no commit atual, log falho e PR → headRefName. */
function ghFor(repoDir: string, opts: { failed?: boolean } = {}) {
  return (argv: string[]) => {
    const sub = `${argv[1]} ${argv[2]}`;
    if (sub === "run list") {
      const sha = git(repoDir, "rev-parse", "HEAD");
      return {
        stdout: JSON.stringify([
          {
            databaseId: 501,
            headSha: sha,
            status: "completed",
            conclusion: opts.failed === false ? "success" : "failure",
            workflowName: "ci",
          },
        ]),
      };
    }
    if (sub === "run view") return { stdout: LOG };
    if (sub === "pr view") return { stdout: JSON.stringify({ headRefName: "feat/x" }) };
    return undefined;
  };
}

describe("SPEC-0015 G4: fixCi", () => {
  test("--pr 7: lê o log falho, roda implement com ele, empurra na mesma branch e para com CI verde", async () => {
    const repo = makeRepo({ branch: "feat/x" });
    const { run, calls } = fakeRunner(repo.dir, ghFor(repo.dir));
    const tasks: string[] = [];
    const res = await fixCi({
      run,
      pr: 7,
      maxAttempts: 2,
      implement: async (task) => {
        tasks.push(task);
        commitFile(repo.dir, "fix.txt");
        return { outcome: "completed", runId: "r1" };
      },
      waitForCi: async (): Promise<CiResult> => ({ conclusion: "success" }),
    });
    expect(res.status).toBe("fixed");
    expect(res.attempts).toBe(1);
    expect(tasks[0]).toContain(LOG);
    expect(tasks[0]).toContain("## Criteria");
    expect(tasks[0]).toContain("| # | Criterion | How to verify |");
    expect(tasks[0]).not.toMatch(/## (Objetivo|Contexto|Escopo|Critérios|Pronto quando|Relatório)/);
    expect(ghCalls(calls, "gh", "run", "view")[0]?.argv).toEqual([
      "gh",
      "run",
      "view",
      "501",
      "--log-failed",
    ]);
    expect(remoteRef(repo.bare, "refs/heads/feat/x")).toBe(git(repo.dir, "rev-parse", "HEAD"));
    expect(remoteRef(repo.bare, "refs/heads/main")).toBe(git(repo.dir, "rev-parse", "main"));
  });

  test("para depois de --max-attempts tentativas com a CI ainda vermelha (padrão de poll com gh)", async () => {
    const repo = makeRepo({ branch: "feat/x" });
    const { run, calls } = fakeRunner(repo.dir, ghFor(repo.dir));
    let n = 0;
    const res = await fixCi({
      run,
      branch: "feat/x",
      maxAttempts: 2,
      sleep: async () => {},
      implement: async () => {
        n += 1;
        commitFile(repo.dir, `fix${n}.txt`);
        return { outcome: "completed" };
      },
    });
    expect(res.status).toBe("exhausted");
    expect(res.attempts).toBe(2);
    expect(n).toBe(2);
    // o poll pergunta pelos runs do commit empurrado
    expect(ghCalls(calls, "gh", "run", "list").some((c) => c.argv.includes("--commit"))).toBe(true);
    expect(calls.filter((c) => c.argv[0] === "git" && c.argv[1] === "push")).toHaveLength(2);
  });

  test("workflow que deixa a correção sem commitar (como o implement real): o hx commita e empurra", async () => {
    const repo = makeRepo({ branch: "feat/x" });
    git(repo.dir, "config", "user.name", "t");
    git(repo.dir, "config", "user.email", "t@t");
    const before = git(repo.dir, "rev-parse", "HEAD");
    const { run } = fakeRunner(repo.dir, ghFor(repo.dir));
    const res = await fixCi({
      run,
      branch: "feat/x",
      maxAttempts: 2,
      implement: async () => {
        writeFileSync(join(repo.dir, "a.txt"), "corrigido\n");
        writeFileSync(join(repo.dir, "novo.txt"), "n\n");
        return { outcome: "completed", runId: "r9" };
      },
      waitForCi: async (): Promise<CiResult> => ({ conclusion: "success" }),
    });
    expect(res.status).toBe("fixed");
    const head = git(repo.dir, "rev-parse", "HEAD");
    expect(head).not.toBe(before);
    expect(git(repo.dir, "status", "--porcelain")).toBe("");
    expect(git(repo.dir, "show", "--name-only", "--format=", "HEAD").split("\n").sort()).toEqual([
      "a.txt",
      "novo.txt",
    ]);
    expect(git(repo.dir, "log", "-1", "--format=%B")).toContain("501");
    expect(remoteRef(repo.bare, "refs/heads/feat/x")).toBe(head);
  });

  test("árvore suja antes da correção: recusa sem chamar o workflow", async () => {
    const repo = makeRepo({ branch: "feat/x" });
    writeFileSync(join(repo.dir, "rascunho.txt"), "wip\n");
    const { run } = fakeRunner(repo.dir, ghFor(repo.dir));
    let called = false;
    await expect(
      fixCi({
        run,
        branch: "feat/x",
        maxAttempts: 1,
        implement: async () => {
          called = true;
          return { outcome: "completed" };
        },
      }),
    ).rejects.toThrow(/não commitadas/);
    expect(called).toBe(false);
  });

  test("sem run falho não chama o workflow", async () => {
    const repo = makeRepo({ branch: "feat/x" });
    const { run } = fakeRunner(repo.dir, ghFor(repo.dir, { failed: false }));
    let called = false;
    const res = await fixCi({
      run,
      branch: "feat/x",
      maxAttempts: 2,
      implement: async () => {
        called = true;
        return { outcome: "completed" };
      },
    });
    expect(res.status).toBe("nothing_to_fix");
    expect(called).toBe(false);
  });

  test("workflow que não conclui ou não commita para sem empurrar", async () => {
    for (const outcome of ["failed_validation", "completed"]) {
      const repo = makeRepo({ branch: "feat/x" });
      const { run, calls } = fakeRunner(repo.dir, ghFor(repo.dir));
      const res = await fixCi({
        run,
        branch: "feat/x",
        maxAttempts: 2,
        implement: async () => ({ outcome }),
      });
      expect(res.status).toBe("stopped");
      expect(calls.some((c) => c.argv[1] === "push")).toBe(false);
    }
  });

  test("recusa main/master e HEAD fora da branch alvo", async () => {
    const repo = makeRepo({ branch: "feat/x" });
    const { run } = fakeRunner(repo.dir, ghFor(repo.dir));
    const implement = async () => ({ outcome: "completed" });
    await expect(fixCi({ run, branch: "main", maxAttempts: 1, implement })).rejects.toThrow(
      /main\/master/,
    );
    await expect(fixCi({ run, branch: "outra", maxAttempts: 1, implement })).rejects.toThrow(
      /checkout/,
    );
  });

  test("gh ausente → erro acionável antes de qualquer outra coisa", async () => {
    const repo = makeRepo({ branch: "feat/x" });
    const { run } = fakeRunner(repo.dir, () => ({ code: 127 }));
    await expect(
      fixCi({
        run,
        branch: "feat/x",
        maxAttempts: 1,
        implement: async () => ({ outcome: "completed" }),
      }),
    ).rejects.toThrow(/gh não encontrado/);
  });
});

test("X15 (ADR-0033): a tarefa do fix-ci nomeia a skill ci-vermelho no Context, antes do log", () => {
  const task = ciTask("feat/x", { databaseId: 9, headSha: "abc" }, "erro");
  const context = task.slice(task.indexOf("## Context"), task.indexOf("## Scope"));
  expect(context).toContain('skill_open("ci-vermelho")');
  expect(context.indexOf("ci-vermelho")).toBeLessThan(context.indexOf("<ci_failed_log>"));
});
