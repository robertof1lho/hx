# Technical debts — Control Center (TUI) and observability

> Living record, not an ADR. Updated as items are closed (move to
> "Closed") or new ones are identified. Origin: session of 2026-09-04 — review of the
> uncommitted Control Center (`src/tui/control-center.tsx`, `providers.ts`,
> `widgets.tsx`) and of the Claude Code + `hx` orchestration deliberation
> (deliberation of 2026-09-04 on Claude Code + hx orchestration; removed on 2026-10-06; it is in the git history: `git log --all -- docs/superpowers`).

## Open

| # | Debt | Where | Symptom / risk | Suggestion |
|---|---|---|---|---|
| 3 | `Orchestrator.openSession()` ignores `manager.runtime` | `src/orchestrator/machine.ts::openSession` | Always builds a raw `AgentLoop`, even if the `manager` profile has `runtime: "claude_agent"` — unlike `runnerFor()` (used by the headless path), which dispatches correctly by `runtime`. Result: the TUI's LIVE session can never really be powered by `claude -p`, even with the profile configured for it. Documented as scenario (c), out of scope, in §5.1 of the orchestration doc. | If scenario (c) is pursued: make `openSession()` dispatch the way `runnerFor()` does, AND give `ClaudeAgentRunner` the streaming/`cancel`/`steering` contract that only `AgentLoop` has today (item 4). |
| 4 | `ClaudeAgentRunner` does not implement the live session contract | `src/kernel/runners.ts::ClaudeAgentRunner` | It only knows how to run `claude -p` from start to finish, blocking, once — no `onChunk` (streaming), no checking `cancel` midway, no draining `steering`. Prerequisite of item 3, if it is ever built. | None yet — depends on a decision about item 3. |

## Whole-branch review of 2026-09-05 (branch `wip/control-center` rebased on `main`)

Review APPROVE-WITH-FIXES. **Blocking** items addressed in a fix wave before the
merge (debts #1 and #2 closed there):

- **C1** `refresh()` rescanned the filesystem per event (it had `live` in the `useCallback`
  deps) — the live record merge moved to render, `refresh` only depends on
  `[services]`.
- **C2** two `openSession()` calls in the same process leaked events between channels and
  `record.id` was `orch.runId` for both — `openSession()` now returns
  `unsubscribe`, `ControlCenter` disposes of the previous session's channel/subscriber,
  each live session gets a distinct id.
- **C3** `refresh()` without try/catch → permanently blank screen if a run dir
  disappeared — `refresh` gained a `catch` + a visible error state; `LocalSessionProvider.list()`
  guards each run dir with `try/catch → []`.
- **I1** `AgentSession.send()` left a dangling user turn on failure
  (`[system, user, user]` on retry, context block lost) — the `catch` now
  does `messages.pop()` and restores `hadUserTurn` if it was the first turn.
- **I2/I3** `/model` did different things on the two screens — it is now always
  per session; `setDefaultModel` also overrides the `model:` pinned in the `manager`
  profile (before, it was a silent no-op if the profile pinned a model).
- Cleanup: `basename(id) !== id` guard in `provider.delete()`; the
  `ClaudeMetricsProvider`/`LangfuseMetricsProvider` stubs (unconditional throw, never
  constructed) removed; "LANGFUSE OBSERVABILITY" panel renamed to make it
  clear it is a local count; `exitTimer` cleared on unmount; tests 1–5 of
  `control-center.test.tsx` moved to an `mkdtempSync` fixture.

**Deferred** (follow-up with a tracking note, they do not block the merge):

| # | Item | Where |
|---|---|---|

Items #3–#6 below (still open) were confirmed by the review as **out of
scope for this branch** — pre-existing in `main`, they are left for "Phases 6+".

## Closed

| Debt | How it was closed | Where |
|---|---|---|
| **#11** `ControlCenter` had no steering | With a turn in flight, Enter does `session.steering.push(texto)` (line `↳ steering enfileirado: …` in the timeline) instead of a second `send`; `AgentLoop` drains it on the next iteration. Ctrl+C with a turn in flight aborts and drains the queue immediately (`• steering descartado (n)`), preserving D10. `openSession` already exposed `session.steering` — no change in the orchestrator. Tests S11a–S11d in `test/tui/control-center.test.tsx` | `src/tui/control-center.tsx` (2026-10-01) |
| **#9** `App` (Phase 4 REPL) became dead code | Removed; `mountApp` keeps mounting `ControlCenter`. The `seed` test ported to `ControlCenter`; steering became #11 | 2026-10-01 |
| **#6** `[budget_agentic]` with all hard caps turned off, combined with external delegation | `max_usd = 5.0` and `max_wall_seconds = 3600` turned back on in `config.toml`; guard in `test/repo-config.test.ts` | 2026-10-01 |
| **#1** Test with ANSI not stripped before comparing a substring (`control-center.test.tsx:248`) | `withoutAnsi` exported from `render.ts`, the assertion goes through it | fix wave of the 2026-09-05 review |
| **#10** Partial turn: an exception in the middle of the tools loop left orphan `assistant.tool_calls` in the history reused by `continueFrom` (400 on the next call) | `AgentLoop` wraps tool execution in `try/catch`: on a throw, `closePartialTurn` pushes a synthetic `role:"tool"` (`ERRO: turno interrompido…`) for each `tool_call` without a result and rethrows. Results already obtained stay; the per-iteration sanitization remains as a safety net. Test `#10 — turno parcial…` in `test/kernel/loop.test.ts` | `src/kernel/loop.ts`, commit `bd3690a` (2026-10-01) |
| **#2** `ControlCenter`'s session list did not refresh by itself | Live record merge in render (C1) + `r` bound on the sessions screen | fix wave of the 2026-09-05 review |
| **#7** `Ctrl+C` to quit did not wait for the in-flight `session.send()` | Quitting (2nd Ctrl+C or end of stdin) aborts the `cancel` and waits for the turn to settle via `settleInFlight`, with an `exitTimeoutMs` cap (default 5 s); then it releases the live session (`unsubscribe` from `openSession`) before unmounting | `src/tui/control-center.tsx`, `src/tui/terminal.ts` — commits `d747dad`, `9760a39` |
| **#8** Minors: `[?1000h` rewritten on every state; terminal stuck in SGR/alt-screen on abnormal death; `truncate(s, n<=1)`; `withoutAnsi` without OSC | Mouse-mode effect separated from the handler; `installTerminalRestore` on `exit`/`SIGINT`/`SIGTERM`/unhandled exception; `truncate` returns `""` for `n<=0`; `withoutAnsi` strips OSC (BEL/ST) | `src/tui/control-center.tsx`, `src/tui/terminal.ts`, `src/tui/app.tsx`, `src/tui/widgets.tsx`, `src/tui/render.ts` — commit `d747dad` |
| `LangfuseExporter` did not capture agentic mode (`agentic_run_start`/`agentic_run_end`) — event names different from the deterministic path, `if (kind === "run_start")` never matched, subsequent `llm_call` silently discarded | The exporter now matches `run_start`\|`agentic_run_start` and `run_end`\|`agentic_run_end` (same `task`/`outcome`/`spend` fields on both paths) | `src/observability/langfuse.ts`, `test/observability/langfuse.test.ts` (2026-09-04) |
| **#5** The interactive session (`openSession`) was not traced by `LangfuseExporter` | Parent trace per session: `openSession()` emits `session_open` with `sessionId` (1st session = `runId`, following ones `runId#n`), `session_turn_start`/`session_turn_end` around each `send()` and `session_close` (idempotent) on `unsubscribe`. The exporter opens the trace on `session_open`, one `session_turn#n` span per turn, hangs `llm_call`/`llm_error` under the open turn and closes + flushes on `session_close`. Validated against local Langfuse 4.36. Caveat: the shim only knows `runId`, so it correlates only with the process's 1st session; and the TUI must call `unsubscribe` on exit for the trace to close | commit `4b1b6df` — `src/observability/langfuse.ts`, `src/orchestrator/machine.ts::openSession`, `test/observability/langfuse-session.test.ts`, `test/orchestrator/open-session.test.ts` (2026-10-01) |
