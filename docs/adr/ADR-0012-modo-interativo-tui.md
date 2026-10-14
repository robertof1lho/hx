# ADR-0012: Interactive mode (terminal TUI)

- **Status:** superseded by SPEC-0005 (Bun is async-native; the threads-vs-asyncio decision no longer exists)
- **Date:** 2026-09-01

## Context

`hx` was born headless (SPEC-0001): a task goes in, `report.json` comes out. The
Claude Code experience is missing — a live session, redirecting the agent, seeing the tool calls
and the prose appear live. The `ROADMAP` already listed **Steering** as a
short-term gap and **Own presentation layer** as out of scope with no trigger; this
spec fires both.

## Decision

**Threads, not asyncio.** The workload is I/O-bound (99% of the time waiting for the LLM and
subprocesses). A thread blocked on `urlopen` costs a negligible amount. `asyncio`
would require rewriting `AgentLoop`, `LLMClient`, `compaction`, `runners`, `spawn_team`
and every tool function, and throwing away the newly stabilized `Spend._lock` +
`ThreadPoolExecutor` design.

**The TUI is presentation — it never imports from `kernel/`.** It consumes `AgentSession` and
`Channel` (in `orchestrator/`) and subscribes to the `EventLog`. Same discipline as the
Langfuse exporter (ADR-0011).

**`AgentSession` (`orchestrator/session.py`) is the live session.** It owns the
`messages` list that survives between inputs; it wraps an `AgentLoop` of the
`manager` profile with `cancel` (threading.Event), `steering` (queue.Queue) and `on_chunk`. The
headless `AgentLoop.run()` stays intact — the three parameters are keyword arguments with a
default that reproduces the current behavior.

**Hybrid execution.** When the agent settles and has changed files (`loop.mutated`),
`AgentSession` runs `run_gates()` and feeds the failure back as a user turn, up to
`max_correction_loops` — the state machine's `IMPLEMENT→VALIDATE→CORRECT` logic,
but triggered by settling instead of fixed states. `commit`
(the `manager`'s tool, ADR-0006) keeps its own guarantee.

**Steering: clean Ctrl+C + live queue.** Ctrl+C sets `cancel` → the loop returns
`interrupted` at the top of the next iteration, never in the middle of a tool call;
`messages` stays intact. Typing while the worker is alive enqueues `[steering] …`,
injected at the next turn boundary without stopping the agent. 2× Ctrl+C within ~1s exits.

**`prompt_toolkit`/`rich` in `[project.optional-dependencies].interactive`.** The
headless/CI path remains installable with zero dependencies (`[dependencies]`
stays `[]`). `hx` without the extras prints the installation instruction.

## Alternatives considered

| Option | Pros | Cons | Why not |
|---|---|---|---|
| Subprocess + JSONL protocol | strong isolation | 2 interpreters, IPC serialization per event, awkward steering-via-stdin | isolation does not pay off for a single-user local tool |
| Async rewrite | native cancellation, natural streaming | rewrites the whole kernel and every tool signature | YAGNI; negligible runtime gain for I/O-bound |
| Textual (full-screen) | panels, mouse | it is an "app", not Claude Code's scrollback; more weight | `rich.Live` + `prompt_toolkit` gives the right feel with less |

## Consequences

**Easy:** a second front end (web, for example) is another consumer of
`AgentSession`/`Channel`, without touching the kernel. Headless and TUI share
`Orchestrator`, `runner_for`, `with_eager_skills`.

**Hard:** the TUI itself (terminal UX with a worker thread) is not testable like the
rest — `render.py` is a pure function and covered; the key wiring uses
`create_pipe_input`/`DummyOutput`; the fine feel stays in manual testing.

**Risk accepted:** Ctrl+C during a tool subprocess (`pytest` in a
`run_command`) does not kill the subprocess — `cancel` only acts at the iteration boundary,
so the subprocess finishes and then the loop stops. Documented; propagated SIGINT stays
as a future trigger.

---

> **Update (2026-09-04):** ported to TypeScript/React Ink in SPEC-0008 (Phase 4 of the TS rewrite). `AgentSession`/`Channel` are now asynchronous (event loop), not threads — see ADR-0015.
