// Q63: `hx init` deixa o repositório pronto para implementação guiada por agentes — instruções
// (`AGENTS.md`, `CLAUDE.md`), glossário, LLM-wiki própria com página de entrada e modelo de
// tarefa — sem sobrescrever nada que o projeto já tenha, e sem depender da release baixar.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initProject } from "../../src/cli-commands/init.ts";
import { scaffoldProject } from "../../src/cli-commands/project-template.ts";
import { DEFAULT_QUOTA, loadConfig } from "../../src/config/index.ts";
import { lintWiki } from "../../src/wiki/lint.ts";
import { loadWorkerPolicies } from "../../src/workers/config.ts";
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
  // Orientação de tarefa com os cabeçalhos em inglês (.ai/PROMPTING.md).
  expect(agents).toContain("`Goal`, `Context`, `Scope`");
  expect(agents).toContain("| # | Criterion | How to verify |");
  expect(agents).not.toMatch(/Como se verifica|Pronto quando|Objetivo/);
  const claude = readFileSync(join(root, "CLAUDE.md"), "utf8");
  expect(claude.startsWith("@AGENTS.md")).toBe(true);
  // O Claude Code oferece o planejamento por design antes de algo novo.
  expect(claude).toContain("`hx-planning-by-design`");
  expect(readFileSync(join(root, "docs/index.md"), "utf8")).toContain(
    "visao-geral-e-por-onde-comecar",
  );
  expect(lintWiki({ root })).toEqual([]);
});

test("T1b: a wiki que o `hx init` grava está em inglês", () => {
  const root = dir();
  scaffoldProject(root, { name: "loja", now: new Date("2026-10-14T12:00:00Z") });
  const read = (rel: string): string => readFileSync(join(root, rel), "utf8");
  const entry = read("docs/concepts/visao-geral-e-por-onde-comecar.md");
  expect(entry).toContain("title: Overview and where to start");
  expect(entry).toContain("status: draft");
  expect(entry).toContain("## Where each truth lives");
  expect(entry).toContain("## Contradictions");
  expect(read("docs/WIKI.md")).toStartWith("# WIKI — the project's knowledge schema");
  expect(read("docs/index.md")).toStartWith("# Wiki index");
  expect(read("docs/index.md")).toContain("| Page | Summary | Status |");
  expect(read("docs/log.md")).toStartWith("# Wiki log");
  expect(read("docs/templates/ADR.md")).toContain("- **Status:** proposed\n- **Date:** {{DATE}}");
  expect(read("docs/templates/SPEC.md")).toContain("| # | Criterion | How to verify |");
  expect(read("docs/templates/RESEARCH.md")).toContain("## Findings");
  expect(read("docs/templates/CONCEPT.md")).toContain("## Contradictions");
  expect(read("docs/templates/TAREFA.md")).toStartWith("# Implementation task template");
  expect(read("AGENTS.md")).toContain("`superseded by ID` on the old one");
  for (const rel of [
    "docs/concepts/visao-geral-e-por-onde-comecar.md",
    "docs/WIKI.md",
    "docs/index.md",
    "docs/log.md",
    "docs/templates/ADR.md",
    "docs/templates/SPEC.md",
    "docs/templates/RESEARCH.md",
    "docs/templates/CONCEPT.md",
    "docs/templates/TAREFA.md",
  ]) {
    expect(read(rel)).not.toMatch(
      /Critério|Como se verifica|Contradições|Decisão|Fora de escopo|\*\*Data:\*\*|proposta|rascunho/,
    );
  }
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

// SPEC-0014 G1 / ADR-0028: a pilha detectada define portões, comandos e caminhos dos workers.
async function initStack(files: Record<string, string>, dirs: string[] = []) {
  const root = join(dir(), "proj");
  mkdirSync(root, { recursive: true });
  for (const d of dirs) mkdirSync(join(root, d), { recursive: true });
  for (const [f, content] of Object.entries(files)) writeFileSync(join(root, f), content);
  await initProject(root, { offline: true, hasAiJail: true, platform: "linux" });
  const cfg = await loadConfig(root);
  const workers = await loadWorkerPolicies(root);
  return { root, cfg, workers, configText: readFileSync(join(root, ".hx/config.toml"), "utf8") };
}

test("SPEC-0014 G1 Python (pyproject.toml): portões pytest, allow_commands e caminhos da pilha", async () => {
  const { cfg, workers } = await initStack(
    { "pyproject.toml": '[project]\nname = "loja"\n\n[tool.ruff]\nline-length = 100\n' },
    ["src/loja", "tests"],
  );
  expect(cfg.gates.map((g) => g.cmd)).toEqual(["ruff check .", "pytest"]);
  const writer = workers["code-writer"];
  expect(writer?.allowCommands).toEqual(["ruff check .", "pytest"]);
  expect(writer?.writePaths).toEqual(["src/**", "tests/**"]);
  expect(writer?.readPaths).toEqual(["src/**", "tests/**", "pyproject.toml"]);
  expect(workers["test-runner"]?.allowCommands).toEqual(["ruff check .", "pytest"]);
  expect(JSON.stringify(workers)).not.toContain("bun");
});

test("SPEC-0014 G1 Python com uv.lock roda os portões no ambiente do projeto", async () => {
  const { cfg } = await initStack({ "pyproject.toml": '[project]\nname = "x"\n', "uv.lock": "" });
  expect(cfg.gates.map((g) => g.cmd)).toEqual(["uv run pytest"]);
});

test("SPEC-0014 G1 Go (go.mod): portões go vet/go test e escrita na raiz com .go", async () => {
  const { cfg, workers } = await initStack({
    "go.mod": "module example.com/x\n\ngo 1.22\n",
    "main.go": "package main\n",
  });
  expect(cfg.gates.map((g) => g.cmd)).toEqual(["go vet ./...", "go test ./..."]);
  expect(workers["code-writer"]?.allowCommands).toEqual(["go vet ./...", "go test ./..."]);
  expect(workers["code-writer"]?.writePaths).toEqual(["."]);
  expect(workers["code-writer"]?.readPaths).toEqual(["."]);
});

test("SPEC-0014 G1 Go sem .go na raiz escreve só nos diretórios de pacote", async () => {
  const { workers } = await initStack({ "go.mod": "module x\n" }, ["cmd/app", "internal"]);
  expect(workers["code-writer"]?.writePaths).toEqual(["cmd/**", "internal/**"]);
  expect(workers["code-writer"]?.readPaths).toEqual(["cmd/**", "internal/**", "go.mod"]);
});

test("SPEC-0014 G1 Rust (Cargo.toml): portões cargo e escrita em src/ e target/", async () => {
  const { cfg, workers } = await initStack(
    { "Cargo.toml": '[package]\nname = "x"\nversion = "0.1.0"\n', "Cargo.lock": "" },
    ["src"],
  );
  expect(cfg.gates.map((g) => g.cmd)).toEqual(["cargo clippy", "cargo test"]);
  expect(workers["code-writer"]?.allowCommands).toEqual(["cargo clippy", "cargo test"]);
  expect(workers["code-writer"]?.writePaths).toEqual(["src/**", "target/**"]);
  expect(workers["code-writer"]?.readPaths).toEqual([
    "src/**",
    "target/**",
    "Cargo.toml",
    "Cargo.lock",
  ]);
});

test("SPEC-0014 G1 Node/Bun (package.json): scripts pelo gerenciador do lockfile", async () => {
  const pnpm = await initStack(
    {
      "package.json": JSON.stringify({ scripts: { test: "vitest", lint: "eslint ." } }),
      "pnpm-lock.yaml": "",
    },
    ["src"],
  );
  expect(pnpm.cfg.gates.map((g) => g.cmd)).toEqual(["pnpm run lint", "pnpm run test"]);
  expect(pnpm.workers["code-writer"]?.allowCommands).toEqual(["pnpm run lint", "pnpm run test"]);
  expect(pnpm.workers["code-writer"]?.writePaths).toEqual(["src/**"]);
  expect(pnpm.workers["code-writer"]?.readPaths).toEqual([
    "src/**",
    "package.json",
    "pnpm-lock.yaml",
    "node_modules/**",
  ]);
  const bun = await initStack({ "package.json": "{}", "bun.lock": "" }, ["src", "test"]);
  expect(bun.cfg.gates.map((g) => g.cmd)).toEqual(["bun test"]);
  expect(bun.workers["code-writer"]?.writePaths).toEqual(["src/**", "test/**"]);
});

test("SPEC-0014 G1 sem pilha detectada: nenhum portão, aviso no config, caminhos src/test", async () => {
  const { cfg, workers, configText } = await initStack({});
  expect(cfg.gates).toEqual([]);
  expect(configText).toContain("Nenhuma pilha detectada");
  expect(workers["code-writer"]?.allowCommands).toEqual([]);
  expect(workers["code-writer"]?.writePaths).toEqual(["src/**", "test/**"]);
});

test("SPEC-0014 W3: sem ai-jail grava backend local e o opt-in unsandboxed_shell comentado", async () => {
  const root = join(dir(), "semjail");
  await initProject(root, { offline: true, hasAiJail: false, platform: "linux" });
  const text = readFileSync(join(root, ".hx/config.toml"), "utf8");
  expect(text).toContain('backend = "local"');
  expect(text).toMatch(/\[workers\]\n(#.*\n)+unsandboxed_shell = true/);
  expect(text).toContain("ai-jail não foi encontrado");
  expect((await loadConfig(root)).operations.backend).toBe("local");
});

test("SPEC-0014 W3: no win32 grava backend local e unsandboxed_shell mesmo com ai-jail no PATH", async () => {
  const root = join(dir(), "windows");
  await initProject(root, { offline: true, hasAiJail: true, platform: "win32" });
  const text = readFileSync(join(root, ".hx/config.toml"), "utf8");
  expect(text).toContain('backend = "local"');
  expect(text).toContain("Windows (ADR-0027)");
  expect(text).toMatch(
    /\[workers\]\n# Sem ai-jail \(Windows\)[^\n]*\n(#.*\n)+unsandboxed_shell = true/,
  );
});

test("SPEC-0014 W3: com ai-jail no Linux não há opt-in sem sandbox", async () => {
  const root = join(dir(), "comjail");
  await initProject(root, { offline: true, hasAiJail: true, platform: "linux" });
  const text = readFileSync(join(root, ".hx/config.toml"), "utf8");
  expect(text).toContain('backend = "jail"');
  expect(text).not.toContain("unsandboxed_shell");
});

test("o config do hx init declara [quota] explícito com o mapa padrão", async () => {
  const { cfg, configText } = await initStack({ "package.json": "{}", "bun.lock": "" });
  expect(configText).toContain(
    "# Qual cota de assinatura cada modelo consome; glob no id, primeiro que casa vence.\n[quota]\n",
  );
  const raw = Bun.TOML.parse(configText) as { quota?: Record<string, string> };
  expect(raw.quota).toEqual({ ...DEFAULT_QUOTA });
  expect(Object.keys(raw.quota ?? {})).toEqual(Object.keys(DEFAULT_QUOTA));
  expect(cfg.quota).toEqual({ ...DEFAULT_QUOTA });
});
