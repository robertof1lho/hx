// ADR-0032: passos opcionais do workflow `implement` (`[workflow]`): todos desligados por padrão;
// valor inválido falha fechado na carga do config, citando a chave.
import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configTemplate } from "../../src/cli-commands/init.ts";
import { loadConfig } from "../../src/config/index.ts";
import { DEFAULT_TEST_PATHS } from "../../src/config/sections.ts";

async function load(
  body: string,
): Promise<{ error: string; cfg?: Awaited<ReturnType<typeof loadConfig>> }> {
  const dir = mkdtempSync(join(tmpdir(), "hx-wfcfg-"));
  writeFileSync(join(dir, "config.toml"), body);
  return loadConfig(dir).then(
    (cfg) => ({ error: "", cfg }),
    (e: unknown) => ({ error: String(e) }),
  );
}

test("C1: sem [workflow] todo passo opcional fica desligado", async () => {
  const { error, cfg } = await load("");
  expect(error).toBe("");
  expect(cfg?.workflow).toEqual({
    oracleAfterCorrections: 0,
    reproduce: false,
    simplify: false,
    reviewPasses: [],
    testPaths: DEFAULT_TEST_PATHS,
  });
});

test("C1: chaves válidas ligam os passos", async () => {
  const { error, cfg } = await load(
    '[workflow]\noracle_after_corrections = 2\nreproduce = true\nsimplify = true\nreview_passes = ["security", "silent-failure"]\ntest_paths = ["spec/**"]\n',
  );
  expect(error).toBe("");
  expect(cfg?.workflow).toEqual({
    oracleAfterCorrections: 2,
    reproduce: true,
    simplify: true,
    reviewPasses: ["security", "silent-failure"],
    testPaths: ["spec/**"],
  });
});

test("C1: valores inválidos falham fechado citando a chave", async () => {
  const cases: Array<[string, string]> = [
    ["oracle_after_corrections = -1", "oracle_after_corrections"],
    ["oracle_after_corrections = 1.5", "oracle_after_corrections"],
    ['oracle_after_corrections = "2"', "oracle_after_corrections"],
    ["reproduce = 1", "reproduce"],
    ['simplify = "yes"', "simplify"],
    ['review_passes = ["security", "perf"]', "review_passes"],
    ['review_passes = "security"', "review_passes"],
    ['review_passes = ["security", "security"]', "review_passes"],
    ["test_paths = []", "test_paths"],
    ['test_paths = ["/abs/**"]', "test_paths"],
    ["simplfy = true", "simplfy"],
  ];
  for (const [line, key] of cases) {
    const { error } = await load(`[workflow]\n${line}\n`);
    expect(error).toContain("[workflow]");
    expect(error).toContain(key);
  }
});

test("C1: oracle_after_corrections acima de max_correction_loops nunca dispararia: recusado", async () => {
  const { error } = await load(
    "[budget]\nmax_correction_loops = 2\n[workflow]\noracle_after_corrections = 3\n",
  );
  expect(error).toContain("max_correction_loops");
  const ok = await load(
    "[budget]\nmax_correction_loops = 2\n[workflow]\noracle_after_corrections = 2\n",
  );
  expect(ok.error).toBe("");
});

test("C1: o template do hx init documenta [workflow] comentado; descomentado, carrega válido", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hx-wfinit-"));
  const text = configTemplate(dir, "v0", "local");
  writeFileSync(join(dir, "config.toml"), text);
  expect((await loadConfig(dir)).workflow.reproduce).toBe(false);
  const block = text
    .split("\n")
    .filter((l) =>
      /^# (\[workflow\]|oracle_after_corrections|reproduce|test_paths|simplify|review_passes) /.test(
        `${l} `,
      ),
    )
    .map((l) => l.slice(2).replace(/\s+#.*$/, ""))
    .join("\n");
  expect(block).toContain("[workflow]");
  const { error, cfg } = await load(`${block}\n`);
  expect(error).toBe("");
  expect(cfg?.workflow).toMatchObject({
    oracleAfterCorrections: 2,
    reproduce: true,
    simplify: true,
    reviewPasses: ["security", "silent-failure"],
  });
});

test("C1: o config deste repositório deixa os passos desligados", async () => {
  const cfg = await loadConfig(join(import.meta.dir, "../.."));
  expect(cfg.workflow.oracleAfterCorrections).toBe(0);
  expect(cfg.workflow.reproduce).toBe(false);
  expect(cfg.workflow.simplify).toBe(false);
  expect(cfg.workflow.reviewPasses).toEqual([]);
});
