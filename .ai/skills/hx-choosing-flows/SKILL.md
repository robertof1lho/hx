---
name: hx-choosing-flows
description: Choose how a task runs under hx - implement workflow, PLAN phase, agentic manager, spec workflow, detached MCP run, or no run - and write the brief in the TAREFA shape. Use when deciding how a task should run under hx; when writing a task, a delegate or a spawn_team assignment for another agent; when a run ended and you must pick the next step.
audience: operator
---
# Choosing the flow and writing the brief

You are the operator's orchestrator (Claude Code or Codex, driving hx through the CLI or MCP) or
an orchestrating agent inside a run (`manager`, `main`) about to hand work to another agent.
The flow decides which phases, gates and reviewers run; the brief is the only context the
receiving agent gets.

## Steps

1. **Classify the task.** Answer four questions: does it have verifiable criteria (a spec or a
   criteria table)? Does it split into pieces with disjoint files and no ordering? Does it need
   outside research? Is it interface work? Done when each question has a yes or no.
2. **Pick the flow** from the table below. When two rows fit, take the one with fewer agents: an
   agentic manager for a single sequential task adds a costly orchestrator seat and buys nothing.
   Done when exactly one row is chosen.
3. **Write the brief** in the `docs/templates/TAREFA.md` shape (rules below). Done when every
   criterion has a `How to verify` and `Scope` names the `Change` perimeter.
4. **Launch and follow.** CLI from a terminal; from Claude Code or Codex, `hx_start` and then
   `hx_wait` in a loop (each call waits at most 300 s), `hx_report` at the end. Follow a stall or
   failure with `hx-observing-runs`. Done when the report is read and every criterion has
   evidence or a reason it is pending.
5. **Close.** Gates green, reviewer `APPROVED`, wiki updated (`hx wiki index`, `hx wiki lint`). In
   the hx repository, work happens in a dedicated worktree on a feature branch and `main` only
   receives `--no-ff` merges (ADR-0014). Done when those hold.

## Flows

| Task shape | Flow | Launch |
|---|---|---|
| one well-specified change, mostly sequential | `implement`: IMPLEMENT → VALIDATE (gates) → REVIEW → CORRECT loop | `hx run "<task>"`; `--spec SPEC-NNNN` when it closes a spec; `--ui` for interface work |
| same, but the change path is unclear or wide | `implement` with a PLAN phase: `planner` writes `.ai/runs/<id>/plan.md`, the implementer gets it as `<plan>` | `hx run --plan "<task>"` |
| independent pieces, or research plus code | agentic: `manager` decomposes, delegates, validates, reviews, commits | `hx run --agentic "<task>"` |
| a project fresh from `hx init` (`AGENTS.md` still has `TODO` lines) | `onboard`: `onboarder` surveys or founds the project, the CLI interviews the operator between runs and configures gates and model, then `spec` (existing); it ends handing the project to Claude Code, which proposes the first task (the backlog's first task, or the scaffold) and drives it through `hx_start` | `hx onboard [--mode existing\|new] [--answers <file>] [--gates] [--handoff]`; `hx init` and plain `hx` lead into it |
| a direction that is not yet a spec | `spec`: `curator` drafts the page, gates `escopo-docs` and `spec-completa`, review | `hx run --workflow spec "<request>"` |
| a recurring task with fixed phases the built-ins do not fit | a project workflow in `.ai/workflows/<name>.ts` (`hx-authoring-workflows`) | `hx run --workflow <name> "<task>"` |
| driven from Claude Code or Codex | detached run that survives the session | `hx_start{project_dir, task or task_file, mode: "workflow" or "agentic", workflow}` |
| judge an existing diff or PR | independent review only | `hx review --diff <a>..<b>` or `--pr <n> [--comment]` |
| a red CI on a branch or PR | fix loop | `hx fix-ci --pr <n>` |
| interactive steering | TUI | `hx` |
| a one-line fix or a single doc/config edit | no run; edit directly and run the gates | — |

`--plan` combines only with the `implement` workflow; `--agentic` does not combine with `--spec`
or `--workflow`. `hx__implement` / `hx__spec` over MCP block until the run ends; prefer
`hx_start`. Useful additions: `--pr` (draft PR after green gates), `--issue <n>`,
`--image <file>`, `--permission-mode auto`, `--budget-usd <n>`.

## Delegating inside a run

| Need | Tool | Profile |
|---|---|---|
| one assignment whose result decides the next step | `delegate` | `implementer`, `researcher`, `reader` |
| independent assignments in parallel | `spawn_team` (`isolation: "worktree"` when two or more write files) | any |
| gates without delivering | `run_validation` | — |
| delivery (runs the gates, refuses on red) | `commit` | `manager` only |

Use `reader` when a cheap model can answer (a listing, "does X exist", run the suite);
`researcher` when the answer needs synthesis across files or the web; `reviewer` for an
independent verdict. `main` delegates only reading and research; its code stays with it.

## Brief rules

- **Self-contained.** The child sees none of your history: name the files to read first and
  point at specs and ADRs by path; hx already injects `AGENTS.md` and `CONTEXT.md`.
- **Verifiable criteria.** Each row says how to prove it: a named test, a command with its
  expected output, or a `file:line` inspection. A task implementing a spec copies the spec's
  rows under `| # | Criterion | How to verify |`, keeping their IDs.
- **Positive scope.** `Change` is the write perimeter, disjoint between parallel siblings;
  `Keep` names what another stream owns.
- **Known deviations with `file:line`** shorten exploration; without them the agent spends its
  budget searching.
- **Report shape**: table criterion → state → evidence, files changed, assumptions.

## After the run

| Signal | Next step |
|---|---|
| a gate fails | fix within the same criterion; `diagnostico-de-bugs` when the cause is unclear |
| reviewer `REJECTED` | its notes are the to-do list; answer every note |
| child report thin, `ok=false` or `max_iterations` | `run_inspect agent=<profile>`, then re-delegate a narrower assignment |
| `CONFLICT:` from a team patch | `skill_open conflitos-de-merge` |
| `BLOCKED:` asking for authorization (auto mode) | the `manager` decides with `authorize`, narrowest pattern |
| run stopped as `halted_*` | read the outcome reason; `hx resume <id>` when the cause is gone |
