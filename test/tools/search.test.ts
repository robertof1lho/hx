import { expect, test } from "bun:test";
// paridade: reference/tests/test_search.py
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Sandbox } from "../../src/tools/fs.ts";
import { searchTools } from "../../src/tools/search.ts";

const hasShell = !!(Bun.which("bash") ?? Bun.which("sh"));

function proj(): string {
  const d = mkdtempSync(join(tmpdir(), "hx-se-"));
  mkdirSync(join(d, "src"));
  writeFileSync(join(d, "src", "app.ts"), "export function foo() {}\n");
  return d;
}

test.skipIf(!hasShell)("grep encontra com arquivo:linha", async () => {
  const [grep] = searchTools(new Sandbox(proj()));
  expect(await grep!.fn({ pattern: "function foo" })).toContain("src/app.ts:1:");
});

test.skipIf(!hasShell)("find_files casa glob", async () => {
  const [, find] = searchTools(new Sandbox(proj()));
  expect(await find!.fn({ glob: "**/*.ts" })).toContain("src/app.ts");
});

test.skipIf(!hasShell)("buscas respeitam os paths de leitura concedidos", async () => {
  const root = proj();
  mkdirSync(join(root, "private"));
  writeFileSync(join(root, "private", "secret.ts"), "export const secret = true;\n");
  const [grep, find] = searchTools(new Sandbox(root, { readPaths: ["src/**"] }));
  expect(await grep!.fn({ pattern: "export const" })).not.toContain("private/secret.ts");
  expect(await find!.fn({ glob: "**/*.ts" })).not.toContain("private/secret.ts");
});
