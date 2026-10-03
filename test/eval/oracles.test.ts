// SPEC-0013 Q11.2: cada check.sh falha no repo inicial (repo@sha), numa cópia descartável.
import { describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { evalCommand } from "../../src/cli-commands/eval.ts";
import { runOracle } from "../../src/eval/oracle.ts";
import { findReposRoot, loadSuite } from "../../src/eval/suite.ts";
import { gitWorkspaces } from "../../src/eval/workspace.ts";

const EVALS = join(import.meta.dir, "..", "..", "evals");
const REPOS = process.env.HX_EVAL_REPOS ?? findReposRoot(EVALS, "os-study-planner") ?? "";
const HAS_REPO = REPOS !== "" && existsSync(join(REPOS, "os-study-planner", ".git"));

describe.skipIf(!HAS_REPO)("oráculos da suíte smoke", () => {
  it("Q11.2: `hx eval smoke --check-oracles` sai com todas as tarefas exit ≠ 0", async () => {
    const out: string[] = [];
    const code = await evalCommand(["smoke", "--check-oracles", "--repos-root", REPOS], {
      evalsDir: EVALS,
      log: (l) => out.push(l),
    });
    expect(code).toBe(0);
    const text = out.join("\n");
    for (const id of [
      "01-visao-geral",
      "02-programa",
      "03-sessoes",
      "04-revisoes",
      "05-simulados",
    ]) {
      expect(text).toMatch(new RegExp(`${id}\\s+exit=[1-9]`));
    }
  }, 60_000);

  it("oráculos 01, 03, 04 e 05 passam no estado já alinhado (c85ec1b)", async () => {
    const suite = loadSuite(EVALS, "smoke");
    const ws = gitWorkspaces(REPOS, suite.overlayDir);
    for (const c of suite.cases.filter((x) => x.id !== "02-programa")) {
      const dir = await ws.prepare({ ...c, sha: "c85ec1b" });
      try {
        const v = await runOracle(c.checkPath, dir);
        expect(`${c.id} ${v.exit} ${v.output}`).toBe(`${c.id} 0 ${v.output}`);
      } finally {
        await ws.dispose(dir);
      }
    }
  }, 60_000);
});
