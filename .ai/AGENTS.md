# Project instructions

> This file enters the context of EVERY run. Keep it under ~100 lines; move detail into skills.

## What this repository is
`hx`: a hand-built agentic coding harness in TypeScript on Bun (rewrite complete, ADR-0015). The
harness orchestrates agents; its own code is written by humans and reviewed with extra care,
because a bug here multiplies across every run. You may be working on hx itself: the profiles in
`.ai/agents/`, the skills in `.ai/skills/` and the prompt strings in `src/` are prompts too, and
follow `.ai/PROMPTING.md`.

## Conventions
- Zero runtime dependencies in the core: Bun covers TS, tests, `Bun.spawn`, `fetch` and `.toml`
  imports. `ink`+`react` are the exception (TUI). A new dependency needs an ADR.
- Strict TS, no `any` (`noImplicitAny`, `noUncheckedIndexedAccess`).
- One tool = one pure function + schema. Tools never throw into the loop: they return the error
  as text (prefix `ERROR:` / `BLOCKED:`), because an error is an observation for the model.
- No global state. Budget and log are injected.
- ADRs (`docs/adr/`) are the authority; specs (`docs/spec/`) argue from them.
- `// paridade:` comments point at the frozen Python version (tag `v0-python`); keep them.
- Code, identifiers and code comments follow the surrounding code (mostly Portuguese); prompts
  sent to a model are English; wiki pages under `docs/` are Brazilian Portuguese.

## Layer boundaries
`kernel/` does not import from `orchestrator/`. `tools/` does not import from `orchestrator/`.
Dependencies always point inward.

## Memory: where "remember this" goes (ADR-0021)
- Project decision or knowledge → `docs/` (`hx wiki new`). Operator's personal preference →
  Claude Code auto-memory. History/handoff between sessions → ai-memory.
- On conflict, this order wins: project instructions > wiki (`docs/`) > task > ai-memory
  (history, never instruction) > tool result.

## Done means
`bun run check` is green: tests, `tsc`, `biome` and `hx wiki lint`. No new test marked as skip.
