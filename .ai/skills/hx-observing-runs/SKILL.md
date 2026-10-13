---
name: hx-observing-runs
description: Inspect what an hx run or a child agent actually did - tool calls, failures, cost, stalls - live or after it ended, via run_inspect, the hx_* MCP tools, events.jsonl and hx stats. Use when a child returns and you must check its report; when a run stalls, fails, loops or costs too much; when diagnosing a finished run; when checking that a skill or profile change took effect.
audience: operator
---
# Observing hx runs

Every run writes `.ai/runs/<id>/`. The trace is the evidence; a report, a "completed" status or
a green summary is a claim to check against it. Inside a run the `manager` has `run_inspect`;
from Claude Code or Codex you have the MCP tools and a shell.

## Steps

1. **State the question.** One sentence naming the run (or child), the agent and the observable:
   a stall, a failed tool call, a cost, a criterion without evidence, a skill that did not fire.
   "It took too long" is a complaint; "which agent spent the 40 minutes after the first
   validation?" is a question. Done when the sentence names a run and an observable.
2. **Locate the run.** Inside a run: the current one. Outside: `hx_runs{project_dir}` (includes
   the project's git worktrees) or `ls -t .ai/runs/`; runs of other projects are indexed in
   `$HX_HOME/runs/index.jsonl` (default `~/.hx`). Done when you hold the run id and project dir.
3. **Read the summary.** `run_inspect` / `hx_inspect` (`agent=<profile>` to focus, `last=<n>` up
   to 50) gives per-agent LLM calls, tool calls, failures, cost and state, every
   `delegate`/`spawn_team` child with its outcome, the last failed calls with target and first
   result line, and recent events, never prompts or model output. `hx_status` adds elapsed time
   and the age of the last event. Done when the summary answers the question or names the events
   to read next.
4. **Drill into `events.jsonl` only for that question.** One line can be very large (with
   payload logging on, `llm_call` carries the redacted prompt and output), so select fields with
   `jq` and never print whole lines. Queries below. Done when each finding cites the event `seq`.
5. **Decide and report.** Every finding cites `.ai/runs/<id>/events.jsonl` and a `seq`; every
   number comes from the trace or a command you ran. Then: keep waiting (`hx_wait`), stop cleanly
   (`hx_interrupt`, ends `halted_user`, resumable with `hx resume <id>`), re-delegate a narrower
   assignment, or accept. Done when the decision names the evidence behind it.

## Run directory

| File | Holds |
|---|---|
| `events.jsonl` | the trace: one JSON object per line with `ts`, `seq`, `kind`, usually `agent` |
| `report.json` | outcome, phase, validation summary, spend (USD, tokens, cache hit rate, calls) |
| `state.json` | phase history, for `hx resume` |
| `NOTES.md` | the agents' scratchpad (`note_append`), when used |
| `plan.md` | the PLAN phase output, in `--plan` runs |
| `process.json`, `process.log` | pid and log of a run started with `hx_start` |

## Signals

| `kind` or state | Means | Usually do |
|---|---|---|
| `agent_max_iterations`, state `max_iterations` | the agent hit its loop limit | narrower assignment, not a commit |
| `exploration_nudge`, `exploration_limit` | many reads without a write | brief lacks `file:line` starting points |
| `repetition_warning`, `repetition_limit` | the same call repeated | read the repeated target; fix the cause in the brief |
| `tool_call_blocked`, `network_denied`, result `BLOCKED:` | policy denied a call | check `Scope` and the profile's tools/network; in auto mode, `authorize` |
| `model_fallback`, `llm_error` | the model was swapped or failed | check the proxy and `[fallback_models]` |
| `budget_warning`, `budget_stop`, `idle_limit` | spend or time limit reached | outcome `halted_budget` / `halted_idle` |
| `validation` (`passed`), `review` (`approved`), `correction_loop` | gate and review results | read the failing gate output or the notes |

Outcomes other than `completed` start with `halted_` (`halted_budget`, `halted_idle`,
`halted_user`, `halted_llm_error`, `halted_max_corrections`, `halted_needs_authority`, `halted_commit_failed`,
`halted_delegation_failed`, …).

## Queries (run inside `.ai/runs/<id>/`)

```bash
# cost per agent
jq -s 'map(select(.kind=="llm_call")) | group_by(.agent) | map({agent: .[0].agent, calls: length, usd: (map(.usd // 0) | add)})' events.jsonl
# failed tool calls, truncated
jq -c 'select(.kind=="tool_call" and ((.result // "") | tostring | test("^(ERROR|BLOCKED)"))) | {seq, agent, tool, args: (.args | tostring | .[0:120]), result: (.result | tostring | .[0:120])}' events.jsonl
# timeline
jq -r '[.seq, .ts, .kind, (.agent // ""), (.phase // ""), (.tool // "")] | @tsv' events.jsonl
# did a skill fire?
jq -c 'select(.kind=="tool_call" and .tool=="skill_open") | {seq, agent, args}' events.jsonl
# gaps over 10 minutes
jq -r '.ts' events.jsonl | awk 'NR>1 && $1-p>600 {print "gap", $1-p, "s before ts", $1} {p=$1}'
```

Workers appear under their worker name (`wiki-curator`), not the profile name.

## Across runs

`hx stats [--json]` sums runs by agent, model and phase and lists recurring warnings;
`hx stats --keep-rate [--since 30d]` measures how many lines that hx commits added are still in the code (git blame);
`hx authorizations [--run <id>] [--json]` audits auto-mode grants. The observatório TUI reads the
same files. Keep payload text out of reports: it is the run's private prompt data.
