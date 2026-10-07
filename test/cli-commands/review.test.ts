// SPEC-0015 G5: `hx review` — perfil reviewer sobre um diff ou PR; veredito na 1ª linha,
// saída 0/1, `--comment` pelo `gh`. Nenhum teste fala com o GitHub: o `gh` é falso.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type DiffReviewer,
  type Exec,
  type ExecResult,
  parseReviewArgs,
  reviewCommand,
  spawnExec,
  statOf,
} from "../../src/cli-commands/review.ts";
import { loadConfig } from "../../src/config/index.ts";
import type { LLMReply, Message } from "../../src/kernel/llm.ts";
import type { RepoDiff } from "../../src/orchestrator/handoff.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";

const EMPTY_HOME = mkdtempSync(join(tmpdir(), "hx-home-empty-"));
const PREV_HOME = process.env.HX_HOME;
beforeAll(() => {
  process.env.HX_HOME = EMPTY_HOME;
});
afterAll(() => {
  // biome-ignore lint/performance/noDelete: remover a env var, não vazá-la como "undefined"
  if (PREV_HOME === undefined) delete process.env.HX_HOME;
  else process.env.HX_HOME = PREV_HOME;
});

const PR_DIFF = [
  "diff --git a/src/a.ts b/src/a.ts",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1 +1,2 @@",
  "-export const a = 1;",
  "+export const a = 2;",
  "+export const marcadorG5 = true;",
  "",
].join("\n");

interface Call {
  argv: string[];
  stdin?: string;
}

/** `gh` falso: responde `pr diff`, `pr view` e `pr review`; registra tudo. */
function fakeGh(opts: { reviewExit?: number } = {}): { exec: Exec; calls: Call[] } {
  const calls: Call[] = [];
  const ok = (stdout: string): ExecResult => ({ exitCode: 0, stdout, stderr: "" });
  const exec: Exec = async (argv, o = {}) => {
    calls.push({ argv, ...(o.stdin !== undefined ? { stdin: o.stdin } : {}) });
    const key = argv.slice(0, 3).join(" ");
    if (key === "gh pr diff") return ok(PR_DIFF);
    if (key === "gh pr view") return ok(JSON.stringify({ title: "Muda a", body: "Troca 1 por 2" }));
    if (key === "gh pr review") {
      return opts.reviewExit
        ? { exitCode: opts.reviewExit, stdout: "", stderr: "HTTP 403" }
        : ok("");
    }
    return { exitCode: 127, stdout: "", stderr: `inesperado: ${argv.join(" ")}` };
  };
  return { exec, calls };
}

function fakeReviewer(output: { approved: boolean | null; notes: string; status: string }): {
  reviewer: DiffReviewer;
  seen: { task: string; diff: RepoDiff }[];
} {
  const seen: { task: string; diff: RepoDiff }[] = [];
  return {
    seen,
    reviewer: async (task, diff) => {
      seen.push({ task, diff });
      return output;
    },
  };
}

function io(): {
  out: string[];
  err: string[];
  deps: { out: (l: string) => void; err: (l: string) => void };
} {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, deps: { out: (l) => out.push(l), err: (l) => err.push(l) } };
}

const APPROVED = { approved: true, notes: "APPROVED\ntudo certo", status: "approved" };
const REJECTED = {
  approved: false,
  notes: "REJECTED\nsrc/a.ts:1 quebra o contrato",
  status: "rejected",
};

test("G5: argumentos — faixa, PR, --comment exige --pr, opção desconhecida", () => {
  expect(parseReviewArgs(["--diff", "main..HEAD"])).toMatchObject({ range: "main..HEAD" });
  expect(parseReviewArgs(["--pr", "7", "--comment"])).toMatchObject({ pr: "7", comment: true });
  expect(parseReviewArgs(["--diff", "--output=x..y"])).toHaveProperty("error");
  expect(parseReviewArgs(["--pr", "sete"])).toHaveProperty("error");
  expect(parseReviewArgs(["--comment"])).toHaveProperty("error");
  expect(parseReviewArgs(["--pr", "7", "--diff", "a..b"])).toHaveProperty("error");
  expect(parseReviewArgs(["--xpto"])).toHaveProperty("error");
});

test("G5: statOf conta +/- por arquivo", () => {
  expect(statOf(PR_DIFF)).toContain("src/a.ts | +2 -1");
  expect(statOf("")).toBe("");
});

test("G5: --pr 7 lê o diff por `gh pr diff 7`; APPROVED → 1ª linha e saída 0", async () => {
  const gh = fakeGh();
  const rev = fakeReviewer(APPROVED);
  const o = io();
  const code = await reviewCommand(["--pr", "7"], {
    exec: gh.exec,
    reviewer: rev.reviewer,
    ...o.deps,
  });
  expect(code).toBe(0);
  expect(o.out[0]).toBe("APPROVED");
  expect(o.out.join("\n")).toContain("tudo certo");
  expect(gh.calls.map((c) => c.argv.join(" "))).toContain("gh pr diff 7");
  expect(rev.seen[0]?.diff.diff).toContain("marcadorG5");
  expect(rev.seen[0]?.task).toContain("PR #7");
  expect(rev.seen[0]?.task).toContain("Troca 1 por 2");
  // sem --comment, nada é publicado
  expect(gh.calls.some((c) => c.argv[2] === "review")).toBe(false);
});

test("G5: REJECTED → saída 1; --comment publica por `gh pr review 7 --comment --body-file -`", async () => {
  const gh = fakeGh();
  const o = io();
  const code = await reviewCommand(["--pr", "7", "--comment"], {
    exec: gh.exec,
    reviewer: fakeReviewer(REJECTED).reviewer,
    ...o.deps,
  });
  expect(code).toBe(1);
  expect(o.out[0]).toBe("REJECTED");
  const post = gh.calls.find((c) => c.argv[2] === "review");
  expect(post?.argv).toEqual(["gh", "pr", "review", "7", "--comment", "--body-file", "-"]);
  expect(post?.stdin).toContain("REJECTED");
  expect(post?.stdin).toContain("src/a.ts:1 quebra o contrato");
});

test("G5: --verdict-as-review mapeia APPROVED → --approve e REJECTED → --request-changes", async () => {
  for (const [verdict, flag] of [
    [APPROVED, "--approve"],
    [REJECTED, "--request-changes"],
  ] as const) {
    const gh = fakeGh();
    await reviewCommand(["--pr", "7", "--verdict-as-review"], {
      exec: gh.exec,
      reviewer: fakeReviewer(verdict).reviewer,
      ...io().deps,
    });
    expect(gh.calls.find((c) => c.argv[2] === "review")?.argv[4]).toBe(flag);
  }
});

test("G5: revisão sem veredito falha fechado (REJECTED, saída 1, comentário e não aprovação)", async () => {
  const gh = fakeGh();
  const o = io();
  const code = await reviewCommand(["--pr", "7", "--verdict-as-review"], {
    exec: gh.exec,
    reviewer: fakeReviewer({ approved: null, notes: "talvez", status: "no_verdict" }).reviewer,
    ...o.deps,
  });
  expect(code).toBe(1);
  expect(o.out[0]).toBe("REJECTED");
  expect(o.out.join("\n")).toContain("sem veredito");
  expect(gh.calls.find((c) => c.argv[2] === "review")?.argv[4]).toBe("--comment");
});

test("G5: falha ao publicar no PR vira saída 1 mesmo aprovado", async () => {
  const gh = fakeGh({ reviewExit: 1 });
  const o = io();
  const code = await reviewCommand(["--pr", "7", "--comment"], {
    exec: gh.exec,
    reviewer: fakeReviewer(APPROVED).reviewer,
    ...o.deps,
  });
  expect(code).toBe(1);
  expect(o.err.join("\n")).toContain("HTTP 403");
});

function repo(): { dir: string; git: (...a: string[]) => void } {
  const dir = mkdtempSync(join(tmpdir(), "hx-g5-"));
  const git = (...a: string[]) => {
    Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir });
  };
  git("init", "-q");
  return { dir, git };
}

test("G5: sem --diff usa HEAD~1..HEAD; com um commit só, o diff staged + working tree", async () => {
  const { dir, git } = repo();
  writeFileSync(join(dir, "x.txt"), "um\n");
  git("add", "-A");
  git("commit", "-qm", "base");
  // um commit só: HEAD~1 não existe → git diff HEAD (mudança não commitada)
  writeFileSync(join(dir, "x.txt"), "um\nmarcadorWorking\n");
  let rev = fakeReviewer(APPROVED);
  await reviewCommand([], { exec: spawnExec(dir), reviewer: rev.reviewer, ...io().deps });
  expect(rev.seen[0]?.diff.diff).toContain("marcadorWorking");
  expect(rev.seen[0]?.task).toContain("git diff HEAD");
  // segundo commit: HEAD~1..HEAD
  git("commit", "-qam", "segundo");
  rev = fakeReviewer(APPROVED);
  await reviewCommand([], { exec: spawnExec(dir), reviewer: rev.reviewer, ...io().deps });
  expect(rev.seen[0]?.task).toContain("HEAD~1..HEAD");
  expect(rev.seen[0]?.diff.diff).toContain("+marcadorWorking");
  expect(rev.seen[0]?.diff.stat).toContain("x.txt | +1 -0");
  // diff vazio: nada a revisar (saída 2)
  const o = io();
  expect(
    await reviewCommand(["--diff", "HEAD..HEAD"], {
      exec: spawnExec(dir),
      reviewer: rev.reviewer,
      ...o.deps,
    }),
  ).toBe(2);
  expect(o.err.join("\n")).toContain("nada a revisar");
}, 15_000);

class SpyLLM {
  seen: { model: string | null; messages: Message[] }[] = [];
  defaultModel = "fake/coder";
  async complete(m: Message[], _t: unknown, model: string | null): Promise<LLMReply> {
    this.seen.push({ model: model ?? this.defaultModel, messages: m });
    return {
      content: "REJECTED\nsrc/a.ts:2 marcadorG5 sem teste",
      toolCalls: [],
      raw: null,
      usage: { inputTokens: 10, outputTokens: 2, costUsd: 0.0001 },
      provider: null,
    };
  }
}

test("G5: orquestrador real — o perfil reviewer recebe o diff do PR e decide a saída", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hx-g5-orch-"));
  mkdirSync(join(dir, ".ai", "agents"), { recursive: true });
  writeFileSync(
    join(dir, ".ai", "agents", "reviewer.md"),
    "---\nname: reviewer\ndescription: d\ntools: read_file\n---\nprompt de reviewer\n",
  );
  writeFileSync(
    join(dir, "config.toml"),
    '[operations]\nbackend = "local"\n[models]\nmain = "fake/coder"\nreviewer = "fake/reviewer"\n',
  );
  const orch = new Orchestrator(await loadConfig(dir), { echo: false });
  const spy = new SpyLLM();
  orch.llm = spy as never;
  orch.rebuildRegistry();
  const o = io();
  const code = await reviewCommand(["--pr", "7"], {
    exec: fakeGh().exec,
    reviewer: (task, diff) => orch.reviewDiff(task, diff),
    ...o.deps,
  });
  expect(code).toBe(1);
  expect(o.out[0]).toBe("REJECTED");
  expect(o.out.join("\n")).toContain("marcadorG5 sem teste");
  const call = spy.seen.find((s) => s.model === "fake/reviewer");
  const prompt = JSON.stringify(call?.messages ?? []);
  expect(prompt).toContain("marcadorG5");
  expect(prompt).toContain("Standalone review of PR #7");
  const events = readFileSync(join(orch.runDir, "events.jsonl"), "utf8");
  expect(events).toContain('"kind":"review"');
}, 15_000);

test("G5: `hx review` com argumento inválido sai com 2 e mostra o uso (ramo da CLI)", () => {
  const CLI = join(import.meta.dir, "..", "..", "src", "cli.ts");
  const r = Bun.spawnSync([process.execPath, "run", CLI, "review", "--pr", "x"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(r.exitCode).toBe(2);
  expect(r.stderr.toString()).toContain("uso: hx review");
});
