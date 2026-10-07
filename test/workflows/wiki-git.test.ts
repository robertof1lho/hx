// SPEC-0013 Q40: falha fechada quando o git não responde (`changedFiles`).
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import { HookRegistry } from "../../src/hooks/registry.ts";
import { Spend } from "../../src/kernel/budget.ts";
import { EventLog } from "../../src/kernel/events.ts";
import { JailOperations } from "../../src/operations/jail.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import { ValidationReport } from "../../src/validation/gates.ts";
import { createRunState } from "../../src/workflows/runner.ts";
import { scopeGate } from "../../src/workflows/spec.ts";
import type { Ctx } from "../../src/workflows/types.ts";
import { changedFiles, wikiReviewNote, withWikiGate } from "../../src/workflows/wiki.ts";
import { healthy, makeFixture } from "../wiki/fixture.ts";

type Sh = Ctx["sh"];
const gitDown: Sh = async () => ({
  exitCode: 128,
  stdout: "",
  stderr: "fatal: not a git repository",
});

async function makeCtx(root: string, sh: Sh): Promise<Ctx> {
  const cfg = await loadConfig(root);
  const runDir = join(root, ".hx", "runs", "r1");
  return {
    cfg,
    input: { task: "x" },
    log: new EventLog(runDir),
    spend: new Spend(),
    budget: cfg.budget,
    hooks: new HookRegistry(),
    registry: new ToolRegistry(),
    runDir,
    state: createRunState("r1", "VALIDATE"),
    agent: async () => ({ ok: true, output: "", iterations: 0, reason: "completed" }),
    worker: async () => ({ ok: true, output: "", iterations: 0, reason: "completed" }),
    gates: async () => new ValidationReport([]),
    sh,
  };
}

function events(ctx: Ctx, kind: string): Record<string, unknown>[] {
  return readFileSync(join(ctx.runDir, "events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as Record<string, unknown>)
    .filter((e) => e.kind === kind);
}

test("Q40.1 git indisponível: changedFiles devolve null e emite wiki_git_unavailable uma vez", async () => {
  const fx = makeFixture();
  try {
    const ctx = await makeCtx(fx.root, gitDown);
    expect(await changedFiles(ctx)).toBeNull();
    expect(await changedFiles(ctx)).toBeNull();
    const ev = events(ctx, "wiki_git_unavailable");
    expect(ev.length).toBe(1);
    expect(ev[0]?.exitCode).toBe(128);
  } finally {
    fx.cleanup();
  }
});

test("Q31.11 changedFiles não trata o .ai-jail da raiz como mudança do agente", async () => {
  const fx = makeFixture();
  try {
    const sh: Sh = async () => ({
      exitCode: 0,
      stdout: "?? .ai-jail\n M src/a.ts\n?? sub/.ai-jail\n?? .ai/runs/x/events.jsonl\n",
      stderr: "",
    });
    const ctx = await makeCtx(fx.root, sh);
    // só o da raiz é artefato do ai-jail; o de subdiretório é conteúdo do projeto
    expect(await changedFiles(ctx)).toEqual(["src/a.ts", "sub/.ai-jail"]);
  } finally {
    fx.cleanup();
  }
});

test("Q40.2 workflow spec: git indisponível reprova o escopo-docs", () => {
  expect(scopeGate(null, ["docs/a.md"]).passed).toBe(false);
  expect(scopeGate([], null).passed).toBe(false);
  expect(scopeGate([], null).output).toContain("git is unavailable");
  expect(scopeGate([], ["docs/a.md"]).passed).toBe(true);
  expect(scopeGate([], ["src/x.ts"]).passed).toBe(false);
  expect(scopeGate(["src/x.ts"], ["src/x.ts", "docs/a.md"]).passed).toBe(true);
});

test("Q40.3 implement: git indisponível vira impacto 'desconhecido' para o revisor", async () => {
  const fx = makeFixture();
  try {
    healthy(fx);
    const ctx = await makeCtx(fx.root, gitDown);
    ctx.state.data.wiki = { baseline: [], spec: null };
    await withWikiGate(ctx, new ValidationReport([]));
    expect(ctx.state.data.wikiImpactUnknown).toBe(true);
    expect(wikiReviewNote(ctx)).toContain("Wiki impact unknown");
  } finally {
    fx.cleanup();
  }
});

// Validação real (não mock) do ai-jail: o `.git` de um worktree é um arquivo que aponta para
// `<repo principal>/.git/worktrees/<nome>`. Antes da Q31 o git saía 128 nos dois modos do jail
// (A12); agora o jail monta o git comum (ver test/operations/jail-git.test.ts) e o `changedFiles`
// enxerga as mudanças do worktree em ambos.
const aiJail = Bun.which("ai-jail");

test.skipIf(!aiJail)(
  "Q40.4 ai-jail: worktree responde ao git nos dois modos (Q31); repo comum segue respondendo",
  async () => {
    const base = mkdtempSync(join(tmpdir(), "hx-q40-"));
    const run = (args: string[], cwd: string) =>
      Bun.spawnSync(args, { cwd, stdout: "ignore", stderr: "ignore" }).exitCode;
    try {
      const main = join(base, "main");
      const wt = join(base, "wt");
      mkdirSync(main);
      run(["git", "init", "-q"], main);
      writeFileSync(join(main, "a.txt"), "a");
      run(["git", "add", "."], main);
      run(["git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "a"], main);
      run(["git", "worktree", "add", "-q", wt], main);
      writeFileSync(join(wt, "b.txt"), "b");
      writeFileSync(join(main, "c.txt"), "c");

      const viaJail =
        (ops: JailOperations): Sh =>
        async (cmd) => {
          const p = Bun.spawnSync(ops.jailArgv(ops.runJailedCmd(cmd)), {
            cwd: ops.root,
            env: process.env,
            stdout: "pipe",
            stderr: "pipe",
          });
          return {
            exitCode: p.exitCode,
            stdout: p.stdout.toString(),
            stderr: p.stderr.toString(),
          };
        };
      // worker com `git` no shell: o projeto entra inteiro só-leitura (jail por caminho)
      const caps = { readPaths: [], writePaths: [], mounts: [], envAllowlist: [], git: true };

      // modo do orquestrador (sem capacidades) e modo worker (jail por caminho)
      const modes = [new JailOperations(wt), new JailOperations(wt).forWorker(caps)];
      for (const ops of modes) {
        const ctx = await makeCtx(wt, viaJail(ops));
        expect(await changedFiles(ctx)).toEqual(["b.txt"]); // sem `.ai-jail`
      }
      // controle: repositório comum no mesmo jail responde
      const ok = await makeCtx(main, viaJail(new JailOperations(main)));
      expect(await changedFiles(ok)).toContain("c.txt");
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  },
  60_000,
);
