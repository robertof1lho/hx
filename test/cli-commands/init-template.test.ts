// Q63: `hx init` deixa o repositório pronto para implementação guiada por agentes — instruções
// (`AGENTS.md`, `CLAUDE.md`), glossário, LLM-wiki própria com página de entrada e modelo de
// tarefa — sem sobrescrever nada que o projeto já tenha, e sem depender da release baixar.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initProject } from "../../src/cli-commands/init.ts";
import { scaffoldProject } from "../../src/cli-commands/project-template.ts";
import { lintWiki } from "../../src/wiki/lint.ts";
import { type FakeReleases, useFakeReleases } from "./fake-releases.ts";

let fake: FakeReleases;
let restore: () => void;
beforeEach(() => {
  ({ fake, restore } = useFakeReleases());
});
afterEach(() => restore());

const dir = (): string => mkdtempSync(join(tmpdir(), "hx-init-tpl-"));

test("T1: o template cria instruções, glossário, wiki com entrada e modelo de tarefa", () => {
  const root = dir();
  const r = scaffoldProject(root, { name: "loja" });
  for (const f of [
    "AGENTS.md",
    "CLAUDE.md",
    ".ai/CONTEXT.md",
    ".ai/agents/.gitkeep",
    ".ai/skills/.gitkeep",
    "experiments/README.md",
    "docs/WIKI.md",
    "docs/index.md",
    "docs/log.md",
    "docs/templates/TAREFA.md",
    "docs/concepts/visao-geral-e-por-onde-comecar.md",
  ]) {
    expect(existsSync(join(root, f))).toBe(true);
    expect(r.created).toContain(f);
  }
  const agents = readFileSync(join(root, "AGENTS.md"), "utf8");
  expect(agents).toContain("# loja");
  expect(agents).toContain("hx wiki orient");
  expect(agents.split("\n").length).toBeLessThanOrEqual(100);
  expect(readFileSync(join(root, "CLAUDE.md"), "utf8").startsWith("@AGENTS.md")).toBe(true);
  expect(readFileSync(join(root, "docs/index.md"), "utf8")).toContain(
    "visao-geral-e-por-onde-comecar",
  );
  expect(lintWiki({ root }).filter((f) => f.severity === "error")).toEqual([]);
});

test("T2: nada que o projeto já tem é sobrescrito", () => {
  const root = dir();
  writeFileSync(join(root, "AGENTS.md"), "meu agents");
  mkdirSync(join(root, "docs"));
  writeFileSync(join(root, "docs", "WIKI.md"), "meu esquema");
  const r = scaffoldProject(root, { name: "x" });
  expect(readFileSync(join(root, "AGENTS.md"), "utf8")).toBe("meu agents");
  expect(readFileSync(join(root, "docs/WIKI.md"), "utf8")).toBe("meu esquema");
  expect(r.skipped).toEqual(expect.arrayContaining(["AGENTS.md", "docs/WIKI.md"]));
});

test("T3: comandos do package.json entram no AGENTS.md", () => {
  const root = dir();
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ scripts: { test: "bun test", check: "bun test && tsc" } }),
  );
  scaffoldProject(root, { name: "x" });
  const agents = readFileSync(join(root, "AGENTS.md"), "utf8");
  expect(agents).toContain("`bun run check`");
  expect(agents).toContain("`bun run test`");
});

test("T4: hx init monta o template junto com .hx/", async () => {
  const root = join(dir(), "novo");
  await initProject(root, { version: "v1.0.0" });
  expect(existsSync(join(root, ".hx", "config.toml"))).toBe(true);
  expect(existsSync(join(root, "AGENTS.md"))).toBe(true);
  expect(existsSync(join(root, "docs", "index.md"))).toBe(true);
});

test("T5: sem release publicada (repo privado, offline) o init segue com o piso embutido", async () => {
  fake.failWith = 404;
  const root = join(dir(), "offline");
  await initProject(root, {});
  expect(existsSync(join(root, ".hx", "config.toml"))).toBe(true);
  expect(existsSync(join(root, ".hx", "lib"))).toBe(false);
  expect(existsSync(join(root, ".hx.lock"))).toBe(false);
  expect(existsSync(join(root, "AGENTS.md"))).toBe(true);
});

test("T6: versão pedida explicitamente que não existe continua falhando alto", async () => {
  fake.failWith = 404;
  await expect(initProject(join(dir(), "v"), { version: "v9.9.9" })).rejects.toThrow(/404/);
});
