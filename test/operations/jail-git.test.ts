// SPEC-0013 Q31: git funciona dentro do jail em worktrees (ADR-0014) com o menor privilégio,
// e o `.ai-jail` não vira mudança do agente. Os testes "ai-jail real" usam o binário de verdade
// (pulados sem ele — o CI não o tem).
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "../../src/config/index.ts";
import { EventLog } from "../../src/kernel/events.ts";
import { JailOperations, gitMountPlan } from "../../src/operations/jail.ts";
import { agenticTools, resolveGitIdentity } from "../../src/tools/agentic.ts";

const hasJail = Bun.which("ai-jail") !== null;
// Worker com `git` no shell: o projeto entra inteiro só-leitura (ver `scopedMountPlan`).
const caps = { readPaths: [], writePaths: [], mounts: [], envAllowlist: [], git: true };

interface Fixture {
  base: string;
  main: string;
  wt: string;
  cleanup(): void;
}

function sh(args: string[], cwd: string): { code: number; out: string } {
  const p = Bun.spawnSync(args, { cwd, stdout: "pipe", stderr: "pipe" });
  return { code: p.exitCode, out: p.stdout.toString() + p.stderr.toString() };
}

const ID = ["-c", "user.name=t", "-c", "user.email=t@t"];

/** Repo principal + worktree irmão, ambos num tmpdir (que o jail não monta por padrão). */
function makeWorktree(): Fixture {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "hx-q31-")));
  const main = join(base, "main");
  const wt = join(base, "wt");
  mkdirSync(main);
  sh(["git", "init", "-q"], main);
  Bun.write(join(main, "a.txt"), "a");
  sh(["git", "add", "."], main);
  sh(["git", ...ID, "commit", "-qm", "a"], main);
  sh(["git", "worktree", "add", "-q", "-b", "feat/q31", wt], main);
  return { base, main, wt, cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

test("Q31.6 gitMountPlan: worktree vinculado → escrita só em objects, refs/heads, logs e no gitdir do worktree", async () => {
  const fx = makeWorktree();
  try {
    await Bun.write(join(fx.main, ".git", "worktrees", "outro", "HEAD"), "x"); // vizinho
    const plan = gitMountPlan(fx.wt);
    const common = join(fx.main, ".git");
    expect(plan.linked).toBe(true);
    expect([...plan.rw].sort()).toEqual(
      [
        join(common, "logs"),
        join(common, "objects"),
        join(common, "refs", "heads"),
        join(common, "worktrees", "wt"),
      ].sort(),
    );
    // config e hooks: execução no host se graváveis → só leitura (cada entrada, sem pai rw)
    expect(plan.ro).toContain(join(common, "config"));
    expect(plan.ro).toContain(join(common, "hooks"));
    expect(plan.ro).toContain(join(common, "HEAD"));
    expect(plan.ro).toContain(join(common, "refs", "tags"));
    // nada rw contém config/hooks, e nenhum caminho ro é ancestral de um rw (o ai-jail ignoraria)
    for (const r of plan.rw) expect(plan.ro.some((p) => r.startsWith(`${p}/`))).toBe(false);
    expect(plan.rw).not.toContain(common);
    // metadados de outros worktrees não são expostos
    expect([...plan.ro, ...plan.rw].some((p) => p.includes("worktrees/outro"))).toBe(false);
  } finally {
    fx.cleanup();
  }
});

test("Q31.6 gitMountPlan: repositório comum, fora de git e raiz inexistente → plano vazio", () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "hx-q31-plain-")));
  try {
    const plain = join(base, "plain");
    mkdirSync(plain);
    sh(["git", "init", "-q"], plain);
    expect(gitMountPlan(plain)).toEqual({ linked: false, ro: [], rw: [] });
    const nogit = join(base, "nogit");
    mkdirSync(nogit);
    expect(gitMountPlan(nogit)).toEqual({ linked: false, ro: [], rw: [] });
    expect(gitMountPlan(join(base, "nao-existe"))).toEqual({ linked: false, ro: [], rw: [] });
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("Q31.7 jailArgv: orquestrador mapeia o plano do git (rw só no que add/commit gravam); worker mapeia tudo só-leitura, sem a config", () => {
  const fx = makeWorktree();
  try {
    const common = join(fx.main, ".git");
    const orch = new JailOperations(fx.wt).jailArgv("true");
    const i = orch.indexOf(join(common, "objects"));
    expect(orch[i - 1]).toBe("--rw-map");
    expect(orch[orch.indexOf(join(common, "config")) - 1]).toBe("--map");
    expect(orch[orch.indexOf(join(common, "worktrees", "wt")) - 1]).toBe("--rw-map");
    expect(orch).not.toContain("--worktree");
    expect(orch).not.toContain(common); // nunca o .git inteiro, nem rw nem ro

    const worker = new JailOperations(fx.wt).forWorker(caps).jailArgv("true");
    // sem --lockdown (descarta --map): o worker usa o jail por caminho e o git do worktree
    // entra todo só-leitura — nenhum rw — e sem a config do repositório principal
    expect(worker).not.toContain("--lockdown");
    expect(worker).not.toContain("--worktree");
    expect(worker).not.toContain("--rw-map");
    expect(worker[worker.indexOf(join(common, "objects")) - 1]).toBe("--map");
    expect(worker).not.toContain(join(common, "config"));
    expect(worker).toContain(join(common, "worktrees", "wt"));
  } finally {
    fx.cleanup();
  }
});

test("Q31.7 jailArgv: sem worktree vinculado nada de git é acrescentado", () => {
  const argv = new JailOperations("/nao/existe").jailArgv("true");
  expect(argv).not.toContain("--worktree");
  expect(argv).toEqual(["ai-jail", "--no-save-config", "--no-network", "--", "sh", "-c", "true"]);
});

test("Q31.11 jailArgv: --no-save-config nos dois modos (o ai-jail não grava .ai-jail na raiz)", () => {
  expect(new JailOperations("/app").jailArgv("true")).toContain("--no-save-config");
  expect(new JailOperations("/app").forWorker(caps).jailArgv("true")).toContain("--no-save-config");
});

test.skipIf(!hasJail)(
  "Q31.8 ai-jail real (orquestrador): status, add, commit e diff funcionam no worktree; hooks e config ficam só leitura",
  async () => {
    const fx = makeWorktree();
    try {
      const ops = new JailOperations(fx.wt);
      await Bun.write(join(fx.wt, "b.txt"), "b");
      const status = await ops.run("git status --porcelain -uall", 30);
      expect(status.exitCode).toBe(0);
      expect(status.stdout).toContain("b.txt");
      expect((await ops.run("git add b.txt", 30)).exitCode).toBe(0);
      const commit = await ops.run(`git ${ID.join(" ")} commit -qm jail`, 30);
      expect(commit.stderr).not.toContain("fatal");
      expect(commit.exitCode).toBe(0);
      await Bun.write(join(fx.wt, "b.txt"), "b2");
      const diff = await ops.run("git diff --stat", 30);
      expect(diff.exitCode).toBe(0);
      expect(diff.stdout).toContain("b.txt");
      // o commit é visível no host, no repositório principal, na branch do worktree
      expect(sh(["git", "log", "--format=%s", "feat/q31"], fx.main).out).toContain("jail");

      const common = join(fx.main, ".git");
      const hook = await ops.run(`echo evil > '${join(common, "hooks", "pre-commit")}'`, 30);
      expect(hook.exitCode).not.toBe(0);
      expect(existsSync(join(common, "hooks", "pre-commit"))).toBe(false);
      const before = readFileSync(join(common, "config"), "utf8");
      const cfg = await ops.run(`echo '[core]' >> '${join(common, "config")}'`, 30);
      expect(cfg.exitCode).not.toBe(0);
      expect(readFileSync(join(common, "config"), "utf8")).toBe(before);
      // fora de refs/heads (ex.: tags) só leitura
      const tag = await ops.run(`echo x > '${join(common, "refs", "tags", "t")}'`, 30);
      expect(tag.exitCode).not.toBe(0);
    } finally {
      fx.cleanup();
    }
  },
  90_000,
);

test.skipIf(!hasJail)(
  "Q31.9 ai-jail real (jail por caminho do worker): status e diff funcionam no worktree; add e commit falham fechado",
  async () => {
    const fx = makeWorktree();
    try {
      const ops = new JailOperations(fx.wt).forWorker(caps);
      await Bun.write(join(fx.wt, "a.txt"), "a2");
      const status = await ops.run("git status --porcelain -uall", 30);
      expect(status.exitCode).toBe(0);
      expect(status.stdout).toContain("a.txt");
      const diff = await ops.run("git diff --stat", 30);
      expect(diff.exitCode).toBe(0);
      expect(diff.stdout).toContain("a.txt");
      expect((await ops.run("git add a.txt", 30)).exitCode).not.toBe(0);
      expect((await ops.run(`git ${ID.join(" ")} commit -qam x`, 30)).exitCode).not.toBe(0);
      expect(sh(["git", "log", "--format=%s", "feat/q31"], fx.main).out).not.toContain("x");
    } finally {
      fx.cleanup();
    }
  },
  90_000,
);

test.skipIf(!hasJail)(
  "Q31.10 ai-jail real: nenhuma execução deixa .ai-jail na raiz (nem como mudança no git)",
  async () => {
    const fx = makeWorktree();
    try {
      for (const ops of [new JailOperations(fx.wt), new JailOperations(fx.wt).forWorker(caps)]) {
        await ops.run("true", 30);
        expect(ops.exists(fx.wt)).toBe(true); // operação síncrona também passa pelo jail
        expect(existsSync(join(fx.wt, ".ai-jail"))).toBe(false);
      }
      expect(sh(["git", "status", "--porcelain", "-uall"], fx.wt).out).not.toContain(".ai-jail");
    } finally {
      fx.cleanup();
    }
  },
  90_000,
);

// ---- Q52 (AG.2): o `commit` do --agentic funciona dentro do jail ------------------------
// Run real `20261005T170638-8b305b`: dentro do jail o git não vê o `~/.gitconfig` do operador e
// o `commit` saía 128 ("Author identity unknown"). A identidade vem do host, no ambiente do comando.
test.skipIf(!hasJail)(
  "AG.2 commit do --agentic dentro do ai-jail real usa a identidade do host",
  async () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "hx-ag2-")));
    try {
      sh(["git", "init", "-q"], base); // sem user.name/user.email locais
      await Bun.write(join(base, "a.txt"), "a");
      const cfg = { gates: [], allowNoGates: true, projectRoot: base } as unknown as Config;
      const ops = new JailOperations(base, 60);
      const logDir = mkdtempSync(join(tmpdir(), "hx-ag2-log-"));
      const [, commit] = agenticTools(cfg, new EventLog(logDir, { echo: false }), { ops });
      const out = await commit!.fn({ message: "feat: no jail" });
      expect(out).toMatch(/^ok: committed/);
      const id = resolveGitIdentity(base);
      expect(sh(["git", "log", "-1", "--format=%an <%ae>|%cn <%ce>"], base).out.trim()).toBe(
        `${id.name} <${id.email}>|${id.name} <${id.email}>`,
      );
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  },
  60_000,
);
