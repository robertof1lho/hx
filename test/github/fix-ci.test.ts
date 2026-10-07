// SPEC-0015 G4: laço de correção da CI com `gh` falso, workflow falso e remoto bare local.
import { describe, expect, test } from "bun:test";
import { type CiResult, fixCi } from "../../src/github/fix-ci.ts";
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
