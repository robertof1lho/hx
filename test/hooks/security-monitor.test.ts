// SPEC-0013 Q32: hooks do projeto (.ai/hooks) testados e sem dependência T1.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { register as registerProtected } from "../../.ai/hooks/protected_paths.ts";
import { register as registerSecurity } from "../../.ai/hooks/security_monitor.ts";
import pkg from "../../package.json";
import { HookRegistry } from "../../src/hooks/registry.ts";

const allowsCommand = (command: string): boolean => {
  const h = new HookRegistry();
  registerSecurity(h);
  return h.checkToolCall("run_command", { command }).allow;
};

test("Q32.2 security_monitor bloqueia run_command com rm -rf", () => {
  const h = new HookRegistry();
  registerSecurity(h);
  expect(h.checkToolCall("run_command", { command: "rm -rf build" }).allow).toBe(false);
  expect(h.checkToolCall("run_command", { command: "ls -la" }).allow).toBe(true);
  expect(h.checkToolCall("read_file", { path: "rm -rf" }).allow).toBe(true);
});

describe("Q32 security_monitor alinhado ao parser de src/tools/shell.ts (Q04.2)", () => {
  test("formas que a Q04.2 manda permitir passam", () => {
    expect(allowsCommand("bun test 2>&1 | tail -50")).toBe(true);
    expect(allowsCommand("bun test src")).toBe(true);
    expect(allowsCommand("git diff -- a.ts")).toBe(true);
    expect(allowsCommand('grep -n "=>" src/a.ts')).toBe(true);
    expect(allowsCommand("grep -rn kill src")).toBe(true);
  });

  test("redirecionamento real e destrutivos por outra grafia continuam bloqueados", () => {
    expect(allowsCommand("echo x > a.txt")).toBe(false);
    expect(allowsCommand("cat a 2>/dev/null")).toBe(false);
    expect(allowsCommand("rm --recursive --force x")).toBe(false);
    expect(allowsCommand("rm -R x")).toBe(false);
    expect(allowsCommand("ls && rm -f x")).toBe(false);
    expect(allowsCommand("find . -name '*.o' -delete")).toBe(false);
    expect(allowsCommand("sudo rm -rf /")).toBe(false);
    expect(allowsCommand("kill -9 1234")).toBe(false);
    expect(allowsCommand("echo $(rm -rf x)")).toBe(false);
  });
});

// tsc alcança .ai/hooks pelos imports deste teste; o biome, pelo script `check`.
test("Q32.1 bun run check cobre .ai/hooks", () => {
  expect(pkg.scripts.check).toContain("biome check src test .ai/hooks");
});

test("Q32.3 package.json sem minimatch", () => {
  const p = pkg as { dependencies?: Record<string, string> };
  expect(p.dependencies?.minimatch).toBeUndefined();
});

describe("Q32.3 protected_paths normaliza o caminho antes de casar", () => {
  const root = mkdtempSync(join(tmpdir(), "hx-protected-"));
  mkdirSync(join(root, ".git"), { recursive: true });
  mkdirSync(join(root, "docs"), { recursive: true });
  symlinkSync(join(root, ".git"), join(root, "atalho"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const deny = (path: string, tool = "write_file"): boolean => {
    const h = new HookRegistry();
    registerProtected(h, { projectRoot: root });
    return h.checkToolCall(tool, { path }).allow === false;
  };

  test("padrões diretos", () => {
    expect(deny("config.toml")).toBe(true);
    expect(deny("./config.toml")).toBe(true);
    expect(deny(".env")).toBe(true);
    expect(deny(".env.local")).toBe(true);
    expect(deny("docs/adr/0001-x.md")).toBe(true);
    expect(deny(".git")).toBe(true);
    expect(deny(".git/HEAD")).toBe(true);
    expect(deny("src/config.toml")).toBe(false);
    expect(deny("src/a.ts")).toBe(false);
    expect(deny(".env", "read_file")).toBe(false);
    expect(deny(".env", "edit_file")).toBe(true);
  });

  test("contornos reproduzidos na auditoria são negados", () => {
    expect(deny("docs/../config.toml")).toBe(true);
    expect(deny(join(root, "config.toml"))).toBe(true);
    expect(deny(".git/hooks/pre-commit")).toBe(true);
    expect(deny("sub/.env")).toBe(true);
    expect(deny("a/b/.env.production")).toBe(true);
    expect(deny(".ai/hooks/security_monitor.ts")).toBe(true);
    expect(deny(".ai/hooks/novo/x.ts")).toBe(true);
    expect(deny("docs/adr/sub/x.md")).toBe(true);
  });

  test("caminho fora da raiz (absoluto ou por ..) é negado", () => {
    expect(deny("/etc/passwd")).toBe(true);
    expect(deny("../fora.txt")).toBe(true);
    expect(deny(join(root, "src/a.ts"))).toBe(false);
  });

  test("symlink que aponta para área protegida é resolvido (realpath)", () => {
    expect(deny("atalho/hooks/pre-commit")).toBe(true);
  });
});
