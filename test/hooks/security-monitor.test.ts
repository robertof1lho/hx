// SPEC-0013 Q32: hooks do projeto (.ai/hooks) testados e sem dependência T1.
import { expect, test } from "bun:test";
import { register as registerProtected } from "../../.ai/hooks/protected_paths.ts";
import { register as registerSecurity } from "../../.ai/hooks/security_monitor.ts";
import pkg from "../../package.json";
import { HookRegistry } from "../../src/hooks/registry.ts";

test("Q32.2 security_monitor bloqueia run_command com rm -rf", () => {
  const h = new HookRegistry();
  registerSecurity(h);
  expect(h.checkToolCall("run_command", { command: "rm -rf build" }).allow).toBe(false);
  expect(h.checkToolCall("run_command", { command: "ls -la" }).allow).toBe(true);
  expect(h.checkToolCall("read_file", { path: "rm -rf" }).allow).toBe(true);
});

// tsc alcança .ai/hooks pelos imports deste teste; o biome, pelo script `check`.
test("Q32.1 bun run check cobre .ai/hooks", () => {
  expect(pkg.scripts.check).toContain("biome check src test .ai/hooks");
});

test("Q32.3 package.json sem minimatch", () => {
  const p = pkg as { dependencies?: Record<string, string> };
  expect(p.dependencies?.minimatch).toBeUndefined();
});

test("Q32.3 protected_paths com Bun.Glob preserva a semântica dos padrões", () => {
  const h = new HookRegistry();
  registerProtected(h);
  const deny = (path: string): boolean => h.checkToolCall("write_file", { path }).allow === false;
  expect(deny("config.toml")).toBe(true);
  expect(deny("./config.toml")).toBe(true);
  expect(deny(".env")).toBe(true);
  expect(deny(".env.local")).toBe(true);
  expect(deny("docs/adr/0001-x.md")).toBe(true);
  expect(deny(".git")).toBe(true);
  expect(deny(".git/HEAD")).toBe(true);
  expect(deny("docs/adr/sub/x.md")).toBe(false);
  expect(deny("src/config.toml")).toBe(false);
  expect(deny("src/a.ts")).toBe(false);
  expect(h.checkToolCall("read_file", { path: ".env" }).allow).toBe(true);
});
