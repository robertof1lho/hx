# Observing runs

Every run writes `.ai/runs/<id>/`: `events.jsonl` (the trace: LLM calls with model, tokens,
cost and duration; tool calls with their results; phases; children; warnings), `report.json`
(final outcome), `NOTES.md` (scratchpad), `state.json` (for `hx resume`).

## Inside a run: `run_inspect` (orchestrator)

`run_inspect` reads the current run's trace without a model call and returns: per-agent LLM
calls, tool calls, failed tool calls, cost and state (`running`, `done`, `max_iterations`,
`budget_stop`, `interrupted`); every `delegate`/`spawn_team` child with its outcome; the last
failed tool calls with target and first result line; the most recent events. Prompts and model
outputs are never included.

Use it:

1. after each child returns, before trusting its report: a child with `failed` tool calls or
   `max_iterations` needs a narrower re-delegation, not a commit;
2. when a report claims tests passed: look for the `run_command` call and its result;
3. before `commit`, to confirm every assignment actually finished.

`agent=<profile>` focuses failures and recent events on one profile; `last=<n>` widens the
window (max 50).

## From outside: MCP control plane

| Tool | Use |
|---|---|
| `hx_runs` | recent runs of a project (and its worktrees) with state, outcome, cost |
| `hx_status` | one run: state, outcome, elapsed, cost, last events in short form |
| `hx_wait` | block up to 300 s for a run to finish |
| `hx_inspect` | the same summary as `run_inspect`, for any run (running or finished) |
| `hx_report` | the final `report.json` and, for agentic runs, the manager's final message |
| `hx_interrupt` | stop cleanly (`halted_user`, resumable) |

Pattern: `hx_start` → `hx_wait` in a loop → on a stall (last event old) or a failure,
`hx_inspect` → decide: wait, interrupt and re-run with a narrower task, or accept.

## Aggregates

`hx stats [--json]` sums runs by agent, model and phase and lists recurring warnings;
`hx authorizations` audits auto-mode grants. The observatório TUI reads the same files.
