// SPEC-0015 D1: git real contra um remoto bare LOCAL e `gh` falso — nenhum teste toca o GitHub.
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProcResult, Runner } from "../../src/github/runner.ts";
import { spawnRunner } from "../../src/github/runner.ts";

const GIT_ENV = {
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@t",
};

export function git(cwd: string, ...args: string[]): string {
  const env: Record<string, string | undefined> = { ...process.env, ...GIT_ENV };
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE"]) delete env[k];
  const p = Bun.spawnSync(["git", ...args], { cwd, env, stdout: "pipe", stderr: "pipe" });
  if (p.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${p.stderr.toString()}`);
  return p.stdout.toString().trim();
}

/** Ref no remoto bare, ou undefined se não existe. */
export function remoteRef(bare: string, ref: string): string | undefined {
  try {
    return git(bare, "rev-parse", "--verify", "--quiet", ref);
  } catch {
    return undefined;
  }
}

export interface Repo {
  dir: string;
  bare: string;
}

/** Clone com `main` publicado no bare e (opcional) uma branch com um commit à frente. */
export function makeRepo(opts: { branch?: string; ahead?: number } = {}): Repo {
  const base = mkdtempSync(join(tmpdir(), "hx-gh-"));
  const bare = join(base, "remote.git");
  const dir = join(base, "work");
  git(base, "init", "-q", "--bare", "-b", "main", bare);
  git(base, "init", "-q", "-b", "main", dir);
  git(dir, "remote", "add", "origin", bare);
  writeFileSync(join(dir, "a.txt"), "a\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  git(dir, "push", "-q", "origin", "main");
  git(dir, "fetch", "-q", "origin");
  if (opts.branch) {
    git(dir, "checkout", "-q", "-b", opts.branch);
    for (let i = 0; i < (opts.ahead ?? 1); i++) commitFile(dir, `f${i}.txt`);
  }
  return { dir, bare };
}

export function commitFile(dir: string, name: string, content = "x\n"): string {
  writeFileSync(join(dir, name), content);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", `add ${name}`);
  return git(dir, "rev-parse", "HEAD");
}

export interface Call {
  argv: string[];
  stdin?: string;
}

/**
 * Runner de teste: `git` real no `cwd`, `gh` respondido por `gh(argv)`. Grava toda chamada.
 * `gh(argv)` devolve undefined para o padrão (código 0, saída vazia).
 */
export function fakeRunner(
  cwd: string,
  gh: (argv: string[], stdin?: string) => Partial<ProcResult> | undefined = () => undefined,
): { run: Runner; calls: Call[] } {
  const real = spawnRunner(cwd);
  const calls: Call[] = [];
  const run: Runner = async (argv, opts = {}) => {
    calls.push({ argv, ...(opts.stdin !== undefined ? { stdin: opts.stdin } : {}) });
    if (argv[0] === "gh") {
      const r = gh(argv, opts.stdin) ?? {};
      return { code: r.code ?? 0, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
    }
    return real(argv, opts);
  };
  return { run, calls };
}

/** Chamadas `gh` cujo argv começa com `prefix`. */
export function ghCalls(calls: Call[], ...prefix: string[]): Call[] {
  return calls.filter((c) => prefix.every((p, i) => c.argv[i] === p));
}

/**
 * `gh` falso executável para os testes do CLI: grava argv e stdin em `$FAKE_GH_LOG`;
 * `FAKE_GH_AUTH=fail` reprova o `auth status`; `pr create` imprime a URL de um PR inexistente.
 */
export function fakeGhBin(): { bin: string; log: string } {
  const bin = mkdtempSync(join(tmpdir(), "hx-fake-gh-"));
  const log = join(bin, "calls.log");
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, "gh"),
    `#!/usr/bin/env bash
echo "ARGV $*" >> "$FAKE_GH_LOG"
case "$1 $2" in
  "auth status")
    if [ "$FAKE_GH_AUTH" = "fail" ]; then echo "You are not logged into any GitHub hosts." >&2; exit 1; fi
    exit 0 ;;
  "pr create")
    while IFS= read -r line; do echo "BODY $line" >> "$FAKE_GH_LOG"; done
    echo "https://github.invalid/o/r/pull/99" ; exit 0 ;;
  "issue view")
    echo '{"title":"Botão quebra","body":"Ao clicar, erro.","labels":[{"name":"bug"}]}' ; exit 0 ;;
esac
echo "fake gh: comando não previsto: $*" >&2
exit 1
`,
  );
  chmodSync(join(bin, "gh"), 0o755);
  return { bin, log };
}
