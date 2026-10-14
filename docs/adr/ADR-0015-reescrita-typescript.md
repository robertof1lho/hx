# ADR-0015: Rewrite in TypeScript (Bun runtime)

- **Status:** accepted — done on 2026-09-05 (SPEC-0005..0009 implemented)
- **Date:** 2026-09-02

## Context
`hx` proved the design in 13 ADRs and 4 specs, but never ran a real task
end to end. The bet is on the ecosystem: TS/Node is where Claude Code, Codex
CLI, the Anthropic SDK and Ink live. A 2026-09-02 brainstorm chose a clean cut,
a phased port, the Bun runtime, a single package.

## Decision
Complete rewrite in TS on Bun, in 5 phases (SPEC-0005..0009), each one porting
a spec/ADR and passing the same acceptance criteria. The Python is frozen:
`git tag v0-python`, `harness/`+`tests/`+`pyproject.toml` → `reference/`, deleted
when the TS passes A1–D12 of all phases. `config.toml` and `.ai/` stay at the
root (data, read by both implementations).

Bun covers TS, the test runner, `Bun.spawn`, `fetch` and `.toml` imports — the core
has ZERO runtime dependencies (the "stdlib only" spirit of SPEC-0001,
preserved). `ink`+`react` come in only in Phase 4 (TUI).

**ADR-0012 (threads vs asyncio) → superseded by SPEC-0005.** It chose
threads only to avoid rewriting everything in async; in Bun, async is the model.

## Consequences
Easy: each ADR 0001–0011/0013 carries over without a change of intent; the acceptance
criteria already exist. Hard: weeks without a runnable harness — mitigated by
`reference/` + tag and by each phase delivering verifiable criteria. Risk: Bun is
newer than Node; `.bun-version` pins the version.

> **Done (2026-09-05):** the 5 phases (SPEC-0005..0009) are implemented and
> merged into `main`. `reference/` (the frozen Python — `harness/` + `tests/` +
> `pyproject.toml`) was **removed** on this same day; the `v0-python` tag (`86254c6`,
> local and on the remote) preserves the Python for reference. The `// paridade:` comments
> in `src/` become historical breadcrumbs — they point at paths that only exist in the
> tag. The "Phases 6+" queue is released in [Gaps and triggers](../concepts/lacunas-e-gatilhos.md).
