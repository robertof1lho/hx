// test/hooks/loader.test.ts
// paridade: reference/tests/test_hooks.py
import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { loadHooks } from "../../src/hooks/loader.ts";
import { BEFORE_LLM_CALL } from "../../src/hooks/registry.ts";

const fakeCfg = {} as import("../../src/config/index.ts").Config;

function hooksDir(): string {
  const d = mkdtempSync(join(tmpdir(), "hx-hooks-"));
  const registryPath = pathToFileURL(
    join(import.meta.dir, "..", "..", "src", "hooks", "registry.ts"),
  ).href;
  writeFileSync(
    join(d, "upper.ts"),
    `import { BEFORE_LLM_CALL } from "${registryPath}";\nexport function register(hooks, _cfg) { hooks.on(BEFORE_LLM_CALL, (p) => String(p).toUpperCase()); }\n`,
  );
  writeFileSync(
    join(d, "_ignora.ts"),
    `export function register() { throw new Error("não deveria carregar"); }\n`,
  );
  writeFileSync(join(d, "sem-register.ts"), "export const x = 1;\n");
  return d;
}

test("carrega *.ts, ignora _prefixados e os sem register()", async () => {
  const h = await loadHooks(hooksDir(), fakeCfg, true);
  expect(h.runFilter(BEFORE_LLM_CALL, "oi")).toBe("OI");
});

test("enabled=false → registry vazio (não importa nada)", async () => {
  const h = await loadHooks(hooksDir(), fakeCfg, false);
  expect(h.runFilter(BEFORE_LLM_CALL, "oi")).toBe("oi");
});

test("dir inexistente → registry vazio", async () => {
  const h = await loadHooks(join(tmpdir(), "nao-existe-hx-xyz"), fakeCfg, true);
  expect(h.runFilter(BEFORE_LLM_CALL, "oi")).toBe("oi");
});

function gateDir(declara: boolean): string {
  const d = mkdtempSync(join(tmpdir(), "hx-hooks-q19-"));
  const registryPath = pathToFileURL(
    join(import.meta.dir, "..", "..", "src", "hooks", "registry.ts"),
  ).href;
  writeFileSync(
    join(d, "gate.ts"),
    `import { BEFORE_TOOL_CALL } from "${registryPath}";\n${declara ? "export const failOpen = true;\n" : ""}export function register(hooks) { hooks.on(BEFORE_TOOL_CALL, () => { throw new Error("boom"); }, { failOpen: true }); }\n`,
  );
  return d;
}

test("Q19.3 failOpen: true só aceito em hook declarado", async () => {
  const semDeclarar = await loadHooks(gateDir(false), fakeCfg);
  const negado = semDeclarar.checkToolCall("bash", {});
  expect(negado.allow).toBe(false);
  expect(negado.failedClosed).toBe(true);

  const declarado = await loadHooks(gateDir(true), fakeCfg);
  expect(declarado.checkToolCall("bash", {}).allow).toBe(true);
});
