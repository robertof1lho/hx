// Q63: padrão de repositório que `hx init` monta para implementação guiada por agentes.
// Uma fonte de instruções para todo agente (`AGENTS.md`, que o `CLAUDE.md` importa), glossário
// (`.ai/CONTEXT.md`), lugar para perfis e skills do projeto, LLM-wiki própria (`hx wiki init`)
// com página de entrada e modelo de tarefa, e `experiments/` para protótipos descartáveis.
// Nunca sobrescreve: num repositório existente, o que já está lá vence.
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ENTRY_PAGE } from "../wiki/docs.ts";
import { initWiki } from "../wiki/scaffold.ts";

export interface ScaffoldResult {
  created: string[];
  skipped: string[];
}

/** Comandos de verificação detectados no projeto, na ordem em que um agente deve rodá-los. */
export function detectCommands(root: string): string[] {
  const out: string[] = [];
  const pkgPath = join(root, "package.json");
  if (existsSync(pkgPath)) {
    let scripts: Record<string, unknown> = {};
    try {
      scripts = (JSON.parse(readFileSync(pkgPath, "utf8")).scripts ?? {}) as Record<
        string,
        unknown
      >;
    } catch {
      scripts = {};
    }
    const has = (f: string): boolean => existsSync(join(root, f));
    const pm = has("pnpm-lock.yaml")
      ? "pnpm"
      : has("yarn.lock")
        ? "yarn"
        : has("package-lock.json")
          ? "npm"
          : "bun";
    for (const name of ["check", "test", "typecheck", "lint", "build"])
      if (typeof scripts[name] === "string") out.push(`${pm} run ${name}`);
  }
  if (existsSync(join(root, "Cargo.toml"))) out.push("cargo test", "cargo clippy");
  if (existsSync(join(root, "go.mod"))) out.push("go test ./...", "go vet ./...");
  if (existsSync(join(root, "pyproject.toml"))) out.push("pytest");
  if (existsSync(join(root, "Makefile"))) out.push("make test");
  return out;
}

/** Um portão gerado pelo `hx init`: o nome vira `[[validation.gates]] name`. */
export interface StackGate {
  name: string;
  cmd: string;
}

/**
 * O que `hx init` gera a partir da pilha detectada (SPEC-0014 D4/G1, ADR-0028): portões, comandos
 * que os workers com shell podem rodar e caminhos de leitura e escrita do code-writer.
 */
export interface ProjectStack {
  /** Pilhas detectadas, na ordem da detecção (`node`, `python`, `go`, `rust`, `make`). */
  stacks: string[];
  gates: StackGate[];
  /** `allow_commands` dos workers com shell: os comandos dos portões. */
  workerCommands: string[];
  readPaths: string[];
  writePaths: string[];
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function topDirs(root: string): string[] {
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith(".") && e.name !== "node_modules")
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

function hasFileWith(dir: string, suffix: string): boolean {
  try {
    return readdirSync(dir).some((f) => f.endsWith(suffix));
  } catch {
    return false;
  }
}

/** Diretórios candidatos que existem, como `dir/**`; nenhum existe → o padrão da pilha. */
function existingOr(root: string, candidates: string[], fallback: string[]): string[] {
  const found = candidates.filter((d) => isDir(join(root, d))).map((d) => `${d}/**`);
  return found.length ? found : fallback;
}

interface StackPart {
  name: string;
  gates: StackGate[];
  /** Manifesto e lockfile: o worker os lê para rodar os portões. */
  manifests: string[];
  readOnly: string[];
  write: string[];
}

const present = (root: string, files: string[]): string[] =>
  files.filter((f) => existsSync(join(root, f)));

function nodePart(root: string): StackPart | null {
  const pkgPath = join(root, "package.json");
  if (!existsSync(pkgPath)) return null;
  let scripts: Record<string, unknown> = {};
  try {
    scripts = (JSON.parse(readFileSync(pkgPath, "utf8")).scripts ?? {}) as Record<string, unknown>;
  } catch {
    scripts = {};
  }
  const locks: Array<[string, string]> = [
    ["pnpm-lock.yaml", "pnpm"],
    ["yarn.lock", "yarn"],
    ["package-lock.json", "npm"],
    ["bun.lock", "bun"],
    ["bun.lockb", "bun"],
  ];
  const lock = locks.find(([file]) => existsSync(join(root, file)));
  const pm = lock?.[1] ?? "bun";
  const has = (name: string): boolean => typeof scripts[name] === "string";
  const gates: StackGate[] = [];
  // `check` costuma agregar os outros: com ele, um portão só.
  if (has("check")) gates.push({ name: "check", cmd: `${pm} run check` });
  else {
    if (has("typecheck")) gates.push({ name: "tipos", cmd: `${pm} run typecheck` });
    if (has("lint")) gates.push({ name: "lint", cmd: `${pm} run lint` });
    if (has("test")) gates.push({ name: "testes", cmd: `${pm} run test` });
    else if (pm === "bun") gates.push({ name: "testes", cmd: "bun test" });
  }
  const write = existingOr(
    root,
    ["src", "lib", "app", "test", "tests", "__tests__"],
    ["src/**", "test/**"],
  );
  return {
    name: "node",
    gates,
    manifests: ["package.json", ...present(root, [...(lock ? [lock[0]] : []), "tsconfig.json"])],
    readOnly: ["node_modules/**"],
    write,
  };
}

function pythonPart(root: string): StackPart | null {
  if (!existsSync(join(root, "pyproject.toml"))) return null;
  let text = "";
  try {
    text = readFileSync(join(root, "pyproject.toml"), "utf8");
  } catch {
    text = "";
  }
  // Gerenciador pelo lockfile: o portão roda no ambiente do projeto.
  const run = existsSync(join(root, "uv.lock"))
    ? "uv run "
    : existsSync(join(root, "poetry.lock"))
      ? "poetry run "
      : "";
  const gates: StackGate[] = [];
  if (/^\[tool\.ruff\b/m.test(text)) gates.push({ name: "lint", cmd: `${run}ruff check .` });
  if (/^\[tool\.mypy\b/m.test(text)) gates.push({ name: "tipos", cmd: `${run}mypy .` });
  gates.push({ name: "testes", cmd: `${run}pytest` });
  // Pacotes de layout plano (diretório com `__init__.py` na raiz) também são código do projeto.
  const packages = topDirs(root).filter((d) => existsSync(join(root, d, "__init__.py")));
  return {
    name: "python",
    gates,
    manifests: present(root, ["pyproject.toml", "uv.lock", "poetry.lock"]),
    readOnly: [],
    // pytest procura em tests/ por convenção: sem diretório de teste, o worker ganha um.
    write: [
      ...existingOr(root, ["src", ...packages], ["src/**"]),
      ...existingOr(root, ["tests", "test"], ["tests/**"]),
    ],
  };
}

function goPart(root: string): StackPart | null {
  if (!existsSync(join(root, "go.mod"))) return null;
  // Go põe pacotes em qualquer diretório e, muitas vezes, `.go` na raiz: aí a escrita é a raiz
  // inteira (segredos e `.git` continuam mascarados pelo jail).
  const goDirs = topDirs(root).filter((d) => hasFileWith(join(root, d), ".go"));
  const write = hasFileWith(root, ".go")
    ? ["."]
    : existingOr(root, [...new Set(["cmd", "internal", "pkg", ...goDirs])], ["."]);
  return {
    name: "go",
    gates: [
      { name: "vet", cmd: "go vet ./..." },
      { name: "testes", cmd: "go test ./..." },
    ],
    manifests: present(root, ["go.mod", "go.sum"]),
    readOnly: [],
    write,
  };
}

function rustPart(root: string): StackPart | null {
  if (!existsSync(join(root, "Cargo.toml"))) return null;
  return {
    name: "rust",
    gates: [
      { name: "lint", cmd: "cargo clippy" },
      { name: "testes", cmd: "cargo test" },
    ],
    manifests: present(root, ["Cargo.toml", "Cargo.lock"]),
    readOnly: [],
    // o cargo escreve o build em target/
    write: [
      ...existingOr(root, ["src", "tests", "benches", "examples"], ["src/**", "tests/**"]),
      "target/**",
    ],
  };
}

function makePart(root: string): StackPart | null {
  if (!existsSync(join(root, "Makefile"))) return null;
  return {
    name: "make",
    gates: [{ name: "testes", cmd: "make test" }],
    manifests: ["Makefile"],
    readOnly: [],
    write: existingOr(root, ["src", "test", "tests"], ["src/**", "test/**"]),
  };
}

/**
 * Detecta a pilha do projeto (SPEC-0014 D4/G1): `package.json` (gerenciador pelo lockfile),
 * `pyproject.toml`, `go.mod`, `Cargo.toml`; `Makefile` só quando nenhuma outra aparece. Um
 * monorepo com mais de uma pilha soma portões e caminhos. Nada detectado: sem portões e os
 * caminhos `src/**`/`test/**` de antes.
 */
export function detectStack(root: string): ProjectStack {
  const parts = [nodePart(root), pythonPart(root), goPart(root), rustPart(root)].filter(
    (p): p is StackPart => p !== null,
  );
  if (!parts.length) {
    const make = makePart(root);
    if (make) parts.push(make);
  }
  const gates: StackGate[] = [];
  for (const part of parts) {
    for (const gate of part.gates) {
      if (gates.some((g) => g.cmd === gate.cmd)) continue;
      // nomes únicos num monorepo: `testes`, depois `testes-go`
      const taken = gates.some((g) => g.name === gate.name);
      gates.push({ name: taken ? `${gate.name}-${part.name}` : gate.name, cmd: gate.cmd });
    }
  }
  const unique = (xs: string[]): string[] => [...new Set(xs)];
  const write = parts.length ? unique(parts.flatMap((p) => p.write)) : ["src/**", "test/**"];
  // A raiz inteira na escrita já cobre tudo; o resto seria redundante.
  const writePaths = write.includes(".") ? ["."] : write;
  const readPaths = writePaths.includes(".")
    ? ["."]
    : unique([...writePaths, ...parts.flatMap((p) => [...p.manifests, ...p.readOnly])]);
  return {
    stacks: parts.map((p) => p.name),
    gates,
    workerCommands: gates.map((g) => g.cmd),
    readPaths,
    writePaths,
  };
}

function agentsTemplate(name: string, commands: string[]): string {
  const cmds = commands.length
    ? commands.map((c) => `- \`${c}\``).join("\n")
    : "- TODO: the single command that runs every check (tests, types, lint). Agents treat it as the definition of done.";
  return `# ${name}

> Instructions for every agent working here: hx runs inject this file, Claude Code imports it
> from \`CLAUDE.md\`, Codex and other tools read it directly. Keep it under ~100 lines: only what
> an agent would get wrong without it. Procedures go into skills (\`.ai/skills/\`), knowledge
> into the wiki (\`docs/\`).

## What this project is
TODO: two or three sentences - what it does, for whom, and the main technology.

## Start here
1. \`hx wiki orient\`, then \`docs/index.md\` (one line per page). The entry page is
   \`${ENTRY_PAGE}\`.
2. Read the ADRs and specs for the area you touch before changing it.

## Commands
${cmds}

## Where things are
| Path | Holds |
|---|---|
| \`docs/\` | the LLM wiki: \`adr/\` decisions, \`spec/\` specs with acceptance criteria, \`concepts/\` current state, \`research/\`, \`raw/\` immutable sources, \`templates/\` |
| \`.ai/agents/\` | this project's agent profiles (override hx defaults by name) |
| \`.ai/skills/\` | this project's skills |
| \`.ai/CONTEXT.md\` | domain glossary |
| \`.hx/\` | hx config (\`config.toml\`: models, gates, backend) and worker policy |
| \`experiments/\` | throwaway prototypes; production code never imports from here |

TODO: one line per top-level source directory once it exists.

## Conventions
- Follow the naming, structure and comment style of the surrounding code.
- Tasks for agents use \`docs/templates/TAREFA.md\`, fully in English including the headings:
  \`Goal\`, \`Context\`, \`Scope\` (\`Change\` / \`Read\` / \`Keep\`), \`Criteria\`, \`Done when\`,
  \`Report\`. Every acceptance criterion is a row of \`| # | Criterion | How to verify |\` (a test,
  a command or a file:line to inspect); a task that implements a spec copies the spec's rows.
- ADRs are the authority; specs argue from them. A hard-to-reverse choice gets an ADR first.

## Wiki
- Search \`docs/index.md\` before creating a page; create with
  \`hx wiki new <adr|spec|research|concept> "<title>"\`, sources with \`hx wiki ingest\`.
- \`docs/index.md\`, \`docs/log.md\` and \`docs/raw/\` change only through \`hx wiki\`.
- Wiki pages are written in English.
- Replace, never delete: \`Supersedes:\` on the new page, \`superseded by ID\` on the old one.
- Close every change with \`hx wiki index\` and \`hx wiki lint\`.

## Done means
The commands above are green, \`hx wiki lint\` has no errors, and every acceptance criterion has
evidence.
`;
}

const CLAUDE_TEMPLATE = `@AGENTS.md

<!-- Claude Code reads CLAUDE.md, not AGENTS.md: the import above keeps one source of truth.
Add below only what is specific to operating this repository with Claude Code. -->

## Planning by design before anything new

Before implementing something new (a feature, command, screen, workflow or business rule),
offer the operator the planning-by-design stage (skill \`hx-planning-by-design\`): Socratic
rounds of questions that settle the scope, the decisions and the criteria, ending in the brief
the hx run receives. Skip the offer for a bug with a clear reproduction, a one-line or single
doc/config edit, or a task that already has a spec.
`;

const CONTEXT_TEMPLATE = `# Glossary

> Maintained by the \`modelo-de-dominio\` skill. Domain terms only, no implementation detail:
> one heading per term, a short definition, and the code name when it differs.

<!-- Example:
## Order
A customer's request to buy one or more items; becomes immutable once paid. Code: \`Pedido\`.
-->
`;

const EXPERIMENTS_README = `# experiments

Throwaway prototypes that answer one question (does this library fit, how should this screen
feel). Production code never imports from here; a prototype that wins is rewritten properly,
with tests, under the real source tree. Record what it taught in the wiki (\`docs/research/\`).
`;

function entryPage(name: string, day: string): string {
  return `---
title: Overview and where to start
type: concept
status: draft
updated: ${day}
confidence: low
summary: Entry page of ${name} - what the project is, where each truth lives and the outline of a work session with agents.
sources: AGENTS.md
---

# Overview and where to start

## What ${name} is
TODO: the problem the project solves, for whom, and its current state in three lines.

## Where each truth lives
| Question | Where |
|---|---|
| How to work here (commands, conventions) | \`AGENTS.md\` |
| Why something is the way it is | \`docs/adr/\` |
| What to build and how to verify it | \`docs/spec/\` (criteria with \`How to verify\`) |
| What exists today | \`docs/concepts/\` |
| The domain vocabulary | \`.ai/CONTEXT.md\` |
| External sources | \`docs/raw/\` (immutable, through \`hx wiki ingest\`) |
| What happened in each run | \`.ai/runs/<id>/\` (\`hx stats\`, \`hx_inspect\`) |

## Outline of a session
1. \`hx wiki orient\` and \`docs/index.md\`.
2. A new direction becomes a spec: \`hx run --workflow spec "<request>"\`.
3. The spec becomes a task in the \`docs/templates/TAREFA.md\` format (in English, headings included) and runs with
   \`hx run --spec SPEC-NNNN "<task>"\` (sequential) or \`hx run --agentic "<task>"\`
   (independent parts).
4. Closing: gates green, reviewer approved, wiki updated (\`hx wiki index\`, \`hx wiki lint\`).

## Contradictions
None recorded.
`;
}

function writeIfAbsent(root: string, rel: string, body: string, out: ScaffoldResult): void {
  const abs = join(root, rel);
  if (existsSync(abs)) {
    out.skipped.push(rel);
    return;
  }
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, body);
  out.created.push(rel);
}

export function scaffoldProject(root: string, opts: { name: string; now?: Date }): ScaffoldResult {
  const out: ScaffoldResult = { created: [], skipped: [] };
  const day = (opts.now ?? new Date()).toISOString().slice(0, 10);
  writeIfAbsent(root, "AGENTS.md", agentsTemplate(opts.name, detectCommands(root)), out);
  writeIfAbsent(root, "CLAUDE.md", CLAUDE_TEMPLATE, out);
  writeIfAbsent(root, ".ai/CONTEXT.md", CONTEXT_TEMPLATE, out);
  writeIfAbsent(root, ".ai/agents/.gitkeep", "", out);
  writeIfAbsent(root, ".ai/skills/.gitkeep", "", out);
  writeIfAbsent(root, "experiments/README.md", EXPERIMENTS_README, out);
  // A página de entrada antes do `initWiki`: o índice gerado por último já a lista.
  writeIfAbsent(root, ENTRY_PAGE, entryPage(opts.name, day), out);
  const wiki = initWiki(root);
  out.created.push(...wiki.created);
  out.skipped.push(...wiki.skipped);
  return out;
}
