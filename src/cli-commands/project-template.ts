// Q63: padrão de repositório que `hx init` monta para implementação guiada por agentes.
// Uma fonte de instruções para todo agente (`AGENTS.md`, que o `CLAUDE.md` importa), glossário
// (`.ai/CONTEXT.md`), lugar para perfis e skills do projeto, LLM-wiki própria (`hx wiki init`)
// com página de entrada e modelo de tarefa, e `experiments/` para protótipos descartáveis.
// Nunca sobrescreve: num repositório existente, o que já está lá vence.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { initWiki } from "../wiki/scaffold.ts";

export interface ScaffoldResult {
  created: string[];
  skipped: string[];
}

export const ENTRY_PAGE = "docs/concepts/visao-geral-e-por-onde-comecar.md";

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
- Tasks for agents use \`docs/templates/TAREFA.md\`; every acceptance criterion carries a
  \`Como se verifica\` column (a test, a command or a file:line to inspect).
- ADRs are the authority; specs argue from them. A hard-to-reverse choice gets an ADR first.

## Wiki
- Search \`docs/index.md\` before creating a page; create with
  \`hx wiki new <adr|spec|research|concept> "<title>"\`, sources with \`hx wiki ingest\`.
- \`docs/index.md\`, \`docs/log.md\` and \`docs/raw/\` change only through \`hx wiki\`.
- Replace, never delete: \`Supersede:\` on the new page, \`substituído por ID\` on the old one.
- Close every change with \`hx wiki index\` and \`hx wiki lint\`.

## Done means
The commands above are green, \`hx wiki lint\` has no errors, and every acceptance criterion has
evidence.
`;
}

const CLAUDE_TEMPLATE = `@AGENTS.md

<!-- Claude Code reads CLAUDE.md, not AGENTS.md: the import above keeps one source of truth.
Add below only what is specific to operating this repository with Claude Code. -->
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
title: Visão geral e por onde começar
type: concept
status: rascunho
updated: ${day}
confidence: low
summary: Porta de entrada de ${name} - o que o projeto é, onde mora cada verdade e o roteiro de uma sessão de trabalho com agentes.
sources: AGENTS.md
---

# Visão geral e por onde começar

## O que é ${name}
TODO: o problema que o projeto resolve, para quem, e o estado atual em três linhas.

## Onde mora cada verdade
| Pergunta | Onde |
|---|---|
| Como trabalhar aqui (comandos, convenções) | \`AGENTS.md\` |
| Por que algo é assim | \`docs/adr/\` |
| O que construir e como verificar | \`docs/spec/\` (critérios com \`Como se verifica\`) |
| O que existe hoje | \`docs/concepts/\` |
| O vocabulário do domínio | \`.ai/CONTEXT.md\` |
| Fontes externas | \`docs/raw/\` (imutáveis, via \`hx wiki ingest\`) |
| O que aconteceu em cada run | \`.ai/runs/<id>/\` (\`hx stats\`, \`hx_inspect\`) |

## Roteiro de uma sessão
1. \`hx wiki orient\` e \`docs/index.md\`.
2. Direção nova vira spec: \`hx run --workflow spec "<pedido>"\`.
3. Spec vira tarefa no formato \`docs/templates/TAREFA.md\` e roda com
   \`hx run --spec SPEC-NNNN "<tarefa>"\` (sequencial) ou \`hx run --agentic "<tarefa>"\`
   (partes independentes).
4. Fechamento: portões verdes, revisor aprovou, wiki atualizada (\`hx wiki index\`, \`hx wiki lint\`).

## Contradições
Nenhuma registrada.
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
