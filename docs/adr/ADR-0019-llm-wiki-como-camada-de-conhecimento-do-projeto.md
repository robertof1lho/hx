# ADR-0019: LLM wiki as the project's knowledge layer

- **Status:** accepted
- **Date:** 2026-10-03
- **Related:** ADR-0001, ADR-0002, ADR-0003, ADR-0014, ADR-0018

## Context

The `hx` documentation (`docs/adr`, `docs/spec`, `docs/research`) is already, in practice, a
knowledge base read and written by agents. But it had no operations or guarantees:
nothing prevented a broken link, an ADR superseded without a mark, a spec citing a file that
was gone, or two pages on the same subject. An agent that reads an outdated page
gets confidently wrong context, which is worse than no context at all.

The "LLM wiki" pattern (Karpathy, Apr/2026) describes the remedy: immutable raw sources, a
Markdown wiki maintained by the agent, and a schema that fixes the conventions; with three operations,
ingest, query and lint. The research that grounded this decision (conversation of 2026-10-03)
separates what is evidence from what is opinion: the gain of accumulating compiled knowledge is
plausible, but the efficiency claims in blogs have no methodology, the scale limit
(~100 to 1,000 pages) is a heuristic, and the central risk is the wiki aging without warning.

## Decision

`docs/` becomes the project's wiki, with three layers and deterministic operations:

1. **Raw sources** in `docs/raw/`, immutable, with `source_url`, `ingested` and `sha256`.
2. **Wiki**: ADRs, SPECs, research (legacy format, bullet header) and **concepts** in
   `docs/concepts/` (frontmatter). We do not migrate the existing pages.
3. **Schema**: `docs/WIKI.md`, plus the `wiki` skill and the `curator` profile for the agents.

Everything that can be decided without an LLM is code (`src/wiki/`, the `hx wiki` command): numbering and
templates (`new`), ingestion with a hash (`ingest`), generated index (`index`), append-only
log (`log`), session summary (`orient`) and **lint** (`lint`). The lint is a gate of
`hx check`: errors fail, warnings are the maintenance queue. The LLM comes in only where there is
judgment: compiling a source into a concept, drafting a spec, resolving a contradiction.

Consistency rules fixed here: a raw source does not change; a contradiction is recorded, not
deleted; supersession, not deletion; every concept cites sources that exist; a single
writer (the `curator`) writes to `docs/`, with the PR as the human gate.

## Alternatives considered

| Alternative | Why not |
|---|---|
| Only `CLAUDE.md`/`AGENTS.md` | Does not scale: the repo's skill says to keep it short, and it does not hold decisions, glossary and sources. |
| RAG over `docs/` (embeddings) | Infra and dependency (T1) for a corpus of dozens of pages; index + context are enough at this scale. Trigger to reopen: going past ~200 pages. |
| Migrate all docs to frontmatter | Rewrites 31 documents for zero gain; the parser reads both formats. |
| Lint done by the LLM | Expensive, not reproducible and cannot be a gate. The checks are about rules, not judgment. |
| Hook that updates the wiki at the end of each task | Automation without a human gate is the pattern's most cited failure mode. It is left for later, behind the `curator`. |

## Consequences

- Easier: creating and numbering docs, finding what already exists, detecting a broken link, an orphan
  page, an altered source and a spec citing code that is gone; agent onboarding in 3 steps.
- Harder: every new concept page needs `summary` and `sources`, otherwise the lint
  fails. It is intentional: a page without a source is what the pattern forbids.
- The lint does not detect a premise that became false for an external reason. Only a human or the
  `curator`, revalidating, catches that; the `conceito-parado` warning (90 days) is only a reminder.
- `caminho-quebrado` and `supersessao` have already flagged 19 real warnings in the existing docs (e.g.:
  SPEC-0008 cites TUI files that no longer exist). They stay as backlog; they do not block
  `hx check`.
- Trigger to revisit: wiki above ~200 pages (consider hybrid search), or more than one
  agent needing to write to `docs/` at the same time (consider locking).
