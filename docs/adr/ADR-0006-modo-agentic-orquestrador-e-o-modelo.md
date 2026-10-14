# ADR-0006: Agentic mode — the orchestrator is the model itself

- **Status:** accepted
- **Date:** 2026-08-31

## Context

ADR-0003 fixed the orchestrator as deterministic code. This ADR does not revoke
that one — it adds a second mode, because the research shows that the right answer
depends on the task; it is not a universal truth.

**Evidence gathered (primary sources, Aug/2026):**

- **Google Research**, "Towards a Science of Scaling Agent Systems" (arXiv
  2512.08296, Jan/2026 — 180 controlled configurations, 5 architectures, 4
  benchmarks): multi-agent coordination improves 80.9% on parallelizable tasks
  (decomposable financial reasoning), but **every** multi-agent variant tested
  gets 39-70% worse on strictly sequential reasoning tasks — the communication
  overhead fragments the reasoning. They also identified a "tool-coordination
  trade-off": the more tools a task requires (e.g. a coding agent with
  16+ tools), the higher the tax of coordinating multiple agents. And the finding most
  relevant to safety: independent systems without supervision amplify error
  17.2×; a central orchestrator contains it at 4.4× — it works as a "validation
  bottleneck".
- **Anthropic itself**, about their orchestrator-workers research system
  (+90.2% over a single agent, ~15× more tokens): "excel at problems divisible into
  parallel research threads, but are less effective for strongly
  interdependent tasks such as programming" — said by the authors of the pattern themselves.
- **Cognition/Devin**, "Multi-Agents: What's Actually Working" (Apr/2026): a manager
  Devin already orchestrates child Devins in production for large tasks, but it required more
  context engineering than expected to fix three recurring failures:
  managers trained for small-scope delegation tend to be too
  prescriptive when they lack deep context; agents assume they share state
  with the children when they do not; communication between agents does not happen by
  default, because the models were not trained for it. The recommended shape:
  **map-reduce-and-manage** — a manager splits, the children execute, the manager
  synthesizes. Unstructured swarms (agents negotiating freely with each other) are,
  in their words, "mostly a distraction".

**Conclusion of the research applied to this harness:** programming is the case where the
literature is most skeptical about naive multi-agent — edits to the same file are
sequential and dependent by nature. That does not mean not building the mode;
Cognition proves it works in production when designed as map-reduce-and-manage,
with a narrow scope per worker and a central validation bottleneck. That is exactly
the design that was implemented.

## Decision

**A new mode, added alongside the deterministic one — neither replaces the
other.** `hx run --agentic "task"` runs a `manager` profile (`.ai/agents/manager.md`)
in the same `AgentLoop` as always, without `orchestrator/machine.py` in the path: when the
manager stops emitting tool calls, the execution ends — there is no fixed sequence of
states waiting for it.

Per the explicit answer to the scope question: **the only guarantee that remains
code is deterministic validation before any commit.** Everything else —
when to validate, whether to review, who reviews, how many times to correct — is the
manager's decision, guided by the `orquestracao-de-time` skill (eager, always loaded).

### How the single guarantee is implemented

`harness/tools/agentic.py::commit` runs `run_gates()` internally and **refuses** the
`git commit` if anything fails — there is no code path inside the tool
that reaches the commit without the gates green first. It is not an instruction in the prompt
that the model can ignore; it is the only exit door the tool offers. Tested
in `tests/test_agentic_tools.py`, including with a spy confirming that `run_gates` is
always called before any commit attempt.

### The team: map-reduce-and-manage, not a swarm

- `manager` — does not write code. It only reads, delegates, validates, commits.
- `implementer` — narrow scope: implements the task it received, does not decompose.
- `researcher`, `reviewer` — the same as in the deterministic mode, reused.
- `spawn_team` (new tool) — dispatches a list of `{agent, task}` truly in parallel
  (`ThreadPoolExecutor`) and returns the aggregated reports. The
  workers do not communicate with each other — only the manager sees the results. This is
  deliberate: it is the "map-reduce", not the "unstructured swarm" that Cognition
  discards.
- `delegate` (already existing) remains available for **sequential** work — the
  skill instructs the manager to prefer repeated `delegate` when a step depends on the
  previous one, and `spawn_team` only when the steps are genuinely independent.

### Budget: a safety net, not governance

The manager decides the order of the work; code no longer forces a per-phase ceiling. But
"the model decides everything" does not mean "no limit at all" — even the five
canonical architectures of the Google Research study define `k = maximum
iterations per agent` as a structural part of the architecture, not as a flow
imposition. `[budget_agentic]` in `config.toml` is that same kind of limit: a
last-resort ceiling, deliberately more generous than `[budget]` (US$ 5.00 vs US$ 0.50
by default), which only exists to prevent literal runaway — not to dictate when to
validate or review.

## What was deliberately left out

| We did not do | Why |
|---|---|
| Direct communication between workers | Cognition calls it a distraction; adds complexity without demonstrated benefit |
| Cross-family reviewer mandatory in code | Explicit question from the user — stays recommended in the skill, not imposed |
| Per-phase budget / hard circuit breaker | Explicit question from the user — becomes a generous safety net, not governance |
| `spawn_team` deciding on its own what is parallelizable | High risk by nature (editing a shared file); the skill instructs the manager to decide this explicitly and to favor sequential when in doubt |

## Consequences

**Easy:** switching between the two modes by CLI flag (`--agentic`), without duplicating
plumbing — `Orchestrator.run_agentic()` reuses `_build_registry`,
`with_eager_skills`, `runner_for`, all already existing.

**Hard:** the agentic mode is not deterministic enough to test the way the
state-machine mode tests (23 of the 35 current tests are for the old mode, exercising
fixed order). The new tests (`test_run_agentic.py`, `test_spawn_team.py`,
`test_agentic_tools.py`) prove the only guaranteed structural property — validation
before commit — and the parallelism mechanics, not a specific flow, because there
is no specific flow to test.

**Risk consciously accepted:** the very research that grounds this ADR is skeptical
about multi-agent for code precisely because of the sequential nature of the work. If in
real use the agentic mode generates more lost work (conflicting edits, bad
decomposition decisions) than the deterministic mode avoids, that is expected by the
literature, not an implementation failure — in that case, the deterministic mode
remains available and is the default recommendation for tasks where the steps
depend on each other.
