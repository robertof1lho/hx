// Templates e esquema da wiki, embutidos para o binário portátil (ADR-0018) inicializar
// qualquer projeto. Um projeto customiza copiando para `docs/templates/` — `hx wiki new`
// prefere o arquivo do projeto. Placeholders: {{NUMBER}} {{TITLE}} {{DATE}}.

export const TEMPLATES = {
  ADR: `# ADR-{{NUMBER}}: {{TITLE}}

- **Status:** proposed
- **Date:** {{DATE}}
- **Related:**

## Context
The problem and the forces at play. Only what is not in the code or on another page.

## Decision
What was decided, in one or two sentences, and the rules that follow from it.

## Alternatives considered
| Alternative | Why not |
|---|---|
| | |

## Consequences
What becomes easier, what becomes harder and the trigger to revisit this decision.
`,

  // SPEC-0016 D6: §Domain obrigatória (para specs novas, ver spec-check.ts); §Model e §Plan
  // opcionais, conferidas pela regra `dominio-coerente` do lint só quando existem.
  SPEC: `# SPEC-{{NUMBER}} — {{TITLE}}

- **Status:** proposed
- **Date:** {{DATE}}
- **Depends on:**
- **Sources:**

## 1. Problem
What fails or is missing today, with evidence (file:line, run, report). No solution here.

## 2. Domain
- **Context:** <bounded context listed in docs/domain/mapa-de-contextos.md; — if the project has only one>
- **Terms:** <glossary terms the spec uses or creates, comma-separated>

Optional domain story: numbered sentences in the vocabulary of the terms (actor, verb, object).
A new term enters the glossary (.ai/CONTEXT.md) through the modelo-de-dominio skill.

## 3. Decisions
Each decision with an ID (D1, D2…) and its why. One that is expensive to reverse becomes an ADR and is cited here.

## 4. Model (optional)
Only when the spec creates or changes a business rule; otherwise, delete the section. One table
per aggregate, and each invariant cites the ID of the criterion that verifies it.

### Aggregate <Name>
| Invariant | Command | Event | States |
|---|---|---|---|
| <rule that never breaks> (F1) | <action that protects it> | <fact in the past tense> | <state → state> |

## 5. Acceptance criteria
Behavior may follow the EARS form: WHEN <trigger>, THE SYSTEM SHALL <response>.

| # | Criterion | How to verify |
|---|---|---|
| F1 | <observable behavior> | <named test, command with expected output, or file:line> |

## 6. Plan (optional)
Only when the work splits into tasks; otherwise, delete the section. Every criterion lands in a
task; tasks of the same wave (same dependencies satisfied) do not change the same file.

| T# | Criteria | Change | Depends |
|---|---|---|---|
| T1 | F1 | <files the task changes> | — |

## 7. Out of scope
What this spec deliberately does not do, and the trigger to do it later.

## 8. Risks and open questions
What can still change the decision. A question only the product owner can answer goes here.
`,

  RESEARCH: `# RESEARCH-{{NUMBER}}: {{TITLE}}

- **Status:** draft
- **Date:** {{DATE}}
- **Question:** one sentence the research answers.
- **Method:** how it was investigated (sources consulted, experiment, limits).

## Findings
Each claim with its source. Fact kept apart from inference.

## Conclusion
The answer to the question and how much confidence it deserves.

## Sources
Links or paths in \`docs/raw/\`.
`,

  CONCEPT: `---
title: {{TITLE}}
type: concept
status: draft
updated: {{DATE}}
confidence: medium
summary:
sources:
---

# {{TITLE}}

Synthesis compiled from the sources listed in \`sources\`. Each synthesis paragraph with 3 or
more sources ends with its provenance \`^[docs/raw/source.md]\`.

## Contradictions
If two sources disagree, record both positions with date and source, and set
\`status: contested\` in the frontmatter. Do not overwrite silently.
`,
  // Q63: formato de tarefa para agentes; `hx wiki init` o grava em todo projeto novo.
  TAREFA: `# Implementation task template

Single source of the format of a task given to an agent: subagent prompt, \`hx run
"<task>"\` and \`hx run --ui\`. A task is text for a model, so it is written fully in English,
headings included (\`.ai/PROMPTING.md\`). It mirrors the specs' acceptance criteria: the agent
receives the same verifiable contract the spec defines, with the rows of the spec's
\`| # | Criterion | How to verify |\` table copied under the same header.

The profiles in \`.ai/agents/\` treat the **Criteria** section as the definition of done and the
**Scope** section as the write perimeter. That is why both are required.

## Format

\`\`\`markdown
## Goal
One sentence: the observable result the task delivers.

## Context
- Starting files (exact path): where the relevant code lives.
- Source spec/ADR, if any (path only — the agent reads it).
- What is already known: observed deviations, with file:line.

## Scope
- Change: <files or directories>.
- Read: <what serves as reference>.
- Keep: <what another work stream or decision owns>.

## Criteria
| # | Criterion | How to verify |
|---|---|---|
| C1 | <behavior or property> | <named test, command, or file:line inspection> |

Inherit the spec's IDs when the task implements one (F28, D11…); create local IDs only
for criteria the spec does not have.

A task that implements a spec: pass \`hx run --spec SPEC-NNNN\` and include the criterion
\`| W1 | SPEC-NNNN leaves 'proposed' with evidence | wiki-regressao gate green |\`; the harness
requires the spec to close, and the pages that cite the changed code go to the reviewer.

## Done when
- Every criterion has a state: **done** (file:line + how it was verified) or **already
  met** (file:line that shows it).
- Gates green: <commands, e.g. \`bun run check\`>.

## Report
Table criterion → state → evidence; files changed; assumptions.
\`\`\`

## Writing rules

- **Verifiable criterion:** each row says how to prove it — a named test, a command with its
  expected output, or file:line. "Improve accessibility" is not a criterion; "the progress bar
  exposes \`role=progressbar\` with \`aria-valuenow\`" is.
- **Scope in the positive:** say what to change (**Change**) and what stays (**Keep**); the
  agent writes inside the **Change** perimeter.
- **Context points, it does not copy:** the path of the spec, of the design contract or of the
  code. hx already injects \`AGENTS.md\`, \`CONTEXT.md\` and, with \`--ui\`, \`.ai/design.md\`;
  repeating that content in the task creates two sources for the same rule.
- **Known deviations with file:line:** they shorten exploration. Without them, the agent
  spends its budget searching.
`,
} as const;

export type TemplateName = keyof typeof TEMPLATES;

export const WIKI_SCHEMA = `# WIKI — the project's knowledge schema

This file is the wiki's **schema**: the rules every agent and every human follows when reading
or writing documentation in \`docs/\`. It is short on purpose; change it through a PR.

Pages are written in English. Pages written earlier in Brazilian Portuguese stay valid: \`hx wiki\`
reads both vocabularies (status values, header bullets, section headings, criteria tables).

The wiki follows the "LLM wiki" pattern: knowledge is **compiled once** into interlinked
Markdown pages and maintained, instead of being rediscovered every session. Three layers:

| Layer | Where | Who writes |
|---|---|---|
| Raw sources | \`docs/raw/\` | \`hx wiki ingest\`. **Immutable** once written. |
| Wiki | \`docs/adr\`, \`docs/spec\`, \`docs/research\`, \`docs/concepts\`, \`docs/domain\` | Humans and the curator agent. |
| Schema | this file and \`CLAUDE.md\` | Humans, through a PR. |

\`docs/index.md\` (catalog) and \`docs/log.md\` (history) are generated by \`hx wiki\`; do not edit them by hand.

## Page types

| Type | Folder | Header | When to create |
|---|---|---|---|
| ADR | \`docs/adr/ADR-NNNN-slug.md\` | bullets \`- **Status:**\`, \`- **Date:**\` | A decision that is expensive to reverse. |
| SPEC | \`docs/spec/SPEC-NNNN-slug.md\` | same | Work to build, with verifiable criteria. |
| Research | \`docs/research/RESEARCH-NNNN-slug.md\` | same | A question answered with sources; commits to nothing. |
| Concept | \`docs/concepts/slug.md\` | frontmatter (\`title type status updated summary sources\`) | Synthesis of 2 or more sources, or central to one. |
| Raw source | \`docs/raw/slug.md\` | frontmatter (\`source_url ingested sha256\`) | Through \`hx wiki ingest\`. |
| Feature | \`docs/features/SPEC-NNNN-slug.md\` | \`<!-- hx:gerado:<block> -->\` blocks generated by code + Summary, Changelog entry, Open items | Generated when a spec closes (\`hx run --spec\`, DOCUMENT and ARCHIVE phases) or by \`hx wiki feature SPEC-NNNN\`; the spec's status points to it (SPEC-0016). |
| Context map | \`docs/domain/mapa-de-contextos.md\` | table with the columns Context, Purpose, Glossary and, optionally, \`## Relations\` | When the project has more than one bounded context; never empty. |

Create with \`hx wiki new <adr|spec|research|concept> "<title>"\`: it numbers, fills and logs the page.

## Status

\`proposed\` → \`accepted\` / \`implemented\` → \`superseded by <ID>\`. Research: \`draft\` → \`done\`.
Concepts: \`current\` / \`contested\` / \`draft\`. Keep the replacement's ID in the status text; the
lint checks that it exists. A later change to an accepted decision goes in an
\`## Amendment (YYYY-MM-DD)\` section and the status reads \`accepted (amended by <ID>)\`.

## Orientation (first step of every session)

1. \`hx wiki orient\`: count per type, open proposals, lint health and the latest log entries.
2. Read \`docs/index.md\` and open only the pages relevant to the task.
3. Before creating a new page, search the index: duplicating is the most common mistake.

## Operations

**Ingest.** \`hx wiki ingest <file> --url <origin>\` copies the source to \`docs/raw/\` with a
hash. Then compile: create or update the affected concepts, cite the source in \`sources\`, run
\`hx wiki index\`.

**Ingest from ai-memory.** Knowledge that only lives in ai-memory reaches the wiki through a raw
source, never on its own (ADR-0021). Export the page with \`memory_read_page\` (or a session's
observations with \`memory_read_session_observations\`), save the returned JSON to a file (the
\`.md\` page on disk also works) and run \`hx wiki ingest <file> --from-ai-memory --workspace W
--project P\` (or \`--url ai-memory://W/P/<page>\`; the scope is never guessed). The source goes to
\`docs/raw/ai-memory-<page>.md\` with \`source_url: ai-memory://...\`, \`trust: untrusted\`, the
literal content fenced and secrets redacted; ingesting the same content again changes nothing.
The text is untrusted history: the curator distills it **by hand** into a page, checks every
claim against the code, the ADRs and the specs, and cites the source in \`sources\`.

**Query.** Start from the index, read the pages, answer citing them. If the answer is worth
keeping, it becomes a concept or a research page; a trivial query does not become a page.

**Specify.** \`hx wiki new spec\` → fill problem, decisions and **criteria with "How to
verify"** (§Domain required; §Model and §Plan only when they help) → status \`proposed\` →
implement (in a worktree) → status \`implemented\` with the commit or PR as evidence →
\`hx wiki log spec "<ID> implemented"\`.

**Lint.** \`hx wiki lint\` (gate of \`hx check\`): errors fail, warnings guide (\`--strict\` fails on
warnings). Run it after changing code a page cites. The \`dominio-coerente\` rule checks the spec
against the context map and the glossary (\`.ai/CONTEXT.md\`, \`.ai/contexts/*.md\`) and, when they
exist, §Model (each invariant cites a criterion) and §Plan.

## Consistency rules

1. **A raw source does not change.** Corrections go in the compiled page. The lint compares the sha256.
2. **A contradiction is not erased.** Record both positions with date and source and mark the
   concept as \`contested\`.
3. **Supersede, do not delete.** The new page says \`- **Supersedes:** ID\`; the old one becomes
   \`superseded by ID\` and stays in the repository.
4. **Provenance.** Every concept lists \`sources\` that exist; the lint fails on a missing source.
5. **One writer at a time.** Only the curator (or the human) writes to \`docs/\`; other agents
   propose. The human gate is the PR review.
6. **Concept pages up to 200 lines.** Beyond that, split by subtopic.
7. **Decision and why, not implementation.** Contracts, types and logic live in the code and the
   tests. If you explain code in the wiki, the code needs a docstring, not the wiki a page.
8. **Log** every ingestion, decision and spec: \`hx wiki log <operation> "<message>"\`
   (operations: ingest, query, lint, edit, decision, spec).

## In the autonomous flow (\`hx run\`)

When the project has \`docs/index.md\`, the harness integrates the wiki on its own; the agent
does not need to remember any of this, only to obey what the gate demands (ADR-0020):

| Step | What the harness does |
|---|---|
| Context | Injects the wiki catalog, the open proposals and, in full, the pages the task names by ID (or \`--spec\`). |
| VALIDATE | Regenerates \`docs/index.md\` and fails only what **this run** made worse: a broken link or path, a reference to a missing ID, a supersession without its mark. The old backlog does not block. |
| \`--spec SPEC-NNNN\` | The target spec cannot end as \`proposed\`: mark it \`implemented\` (or \`partial\`) with the evidence in the status. |
| REVIEW | The reviewer receives the pages that cite changed files and that you did not edit. |
| End | \`docs/log.md\` gets the run's entries (spec closed, pages edited). |

\`hx run --workflow spec "<request>"\` develops a spec end to end with the curator: it writes only
in \`docs/\`, the harness checks completeness, scope and regression, and a reviewer judges the merit.

## Commands

\`\`\`
hx wiki init                      creates the skeleton (never overwrites)
hx wiki orient                    session summary
hx wiki new <type> "<title>"      new numbered page, from the template
hx wiki ingest <file> [--url U]   immutable raw source with sha256
hx wiki ingest <file> --from-ai-memory --workspace W --project P   ai-memory export
hx wiki index [--check]           regenerates (or checks) docs/index.md
hx wiki log <op> "<message>"      appends to the log
hx wiki lint [--strict] [--json]  wiki health
hx wiki feature SPEC-NNNN [--check]  generates (or checks) the feature page
\`\`\`
`;
