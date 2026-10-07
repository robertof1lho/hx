// paridade: reference/tests/test_cli_surface.py (degradação sem ink)
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import { runTui } from "../../src/tui/run.ts";

function projeto(): string {
  const d = mkdtempSync(join(tmpdir(), "hx-runtui-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  writeFileSync(
    join(d, ".ai", "agents", "manager.md"),
    "---\nname: manager\ndescription: d\n---\np\n",
  );
  writeFileSync(join(d, "config.toml"), '[operations]\nbackend = "local"\n[models]\nmain = "m"\n');
  return d;
}

test("load que lança erro de módulo → mensagem clara + retorno 1", async () => {
  const cfg = await loadConfig(projeto());
  const errs: string[] = [];
  const orig = process.stderr.write.bind(process.stderr);
  (process.stderr.write as unknown) = (s: string) => {
    errs.push(String(s));
    return true;
  };
  try {
    const code = await runTui(cfg, undefined, () => {
      throw new Error("Cannot find package 'ink' from 'src/tui/run.ts'");
    });
    expect(code).toBe(1);
  } finally {
    (process.stderr.write as unknown) = orig;
  }
  expect(errs.join("")).toContain("bun add react ink");
});

test("load com mountApp → runTui devolve o código do mountApp", async () => {
  const cfg = await loadConfig(projeto());
  let recebeuSeed: string | undefined = "NAO_CHAMADO";
  const code = await runTui(cfg, "faça X", async () => ({
    mountApp: async (_orch, seed) => {
      recebeuSeed = seed;
      return 0;
    },
  }));
  expect(code).toBe(0);
  expect(recebeuSeed).toBe("faça X");
});

test("erro não relacionado a módulo é re-lançado", async () => {
  const cfg = await loadConfig(projeto());
  await expect(
    runTui(cfg, undefined, () => {
      throw new Error("boom qualquer");
    }),
  ).rejects.toThrow("boom qualquer");
});
