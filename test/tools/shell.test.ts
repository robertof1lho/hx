import { expect, test } from "bun:test";
// paridade: reference/tests/test_tools.py
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Sandbox } from "../../src/tools/fs.ts";
import { shellTools } from "../../src/tools/shell.ts";

const hasShell = !!(Bun.which("bash") ?? Bun.which("sh"));

test("allowlist por prefixo bloqueia o que não está listada", async () => {
  const sb = new Sandbox(mkdtempSync(join(tmpdir(), "hx-sh-")));
  const [run] = shellTools(sb, ["echo", "ls"]);
  expect(await run!.fn({ command: "rm -rf /" })).toMatch(/^BLOQUEADO/);
});

test.skipIf(!hasShell)("comando na allowlist executa e reporta exit", async () => {
  const sb = new Sandbox(mkdtempSync(join(tmpdir(), "hx-sh-")));
  const [run] = shellTools(sb, ["echo", "ls"]);
  expect(await run!.fn({ command: "echo oi" })).toContain("exit=0");
});

test.skipIf(!hasShell)("yolo desativa a allowlist", async () => {
  const sb = new Sandbox(mkdtempSync(join(tmpdir(), "hx-sh-")));
  const [run] = shellTools(sb, [], { yolo: true });
  expect(await run!.fn({ command: "echo livre" })).toContain("livre");
});
