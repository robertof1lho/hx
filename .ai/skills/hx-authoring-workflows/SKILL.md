---
name: hx-authoring-workflows
description: Write a custom deterministic hx workflow - a TypeScript state machine in .ai/workflows/ whose phases call agents and gates and whose transitions code decides. Use when a recurring task has a fixed shape (upgrade a dependency, triage an issue, sync docs, prepare a release) that implement, spec and agentic do not fit; when changing or debugging a project workflow.
audience: operator
---
# Authoring an hx workflow

A workflow is one TypeScript module in `<project>/.ai/workflows/<name>.ts`. hx imports every
`*.ts` there at startup (SPEC-0010 D4) and registers its export next to the built-ins
(`implement`, `spec`, `onboard`). It runs as `hx run --workflow <name> "<task>"`, as
`hx_start{mode: "workflow", workflow: "<name>"}` over MCP, and as the synchronous MCP tool
`hx__<name>`. The runner loops `phase.run(ctx)` → `phase.next(result, state)` until a phase
returns `DONE` or `FAIL`. The model works inside `run`; the code in `next` picks the
transition. That split is what makes the workflow deterministic.

The file to copy is [`fix-failing-tests.ts`](fix-failing-tests.ts), next to this one: a
self-contained example tested in the hx repository (`test/workflows/authoring-example.test.ts`).

## Steps

1. **Confirm a workflow is the right tool.**

   | Need | Do |
   |---|---|
   | change code and gate it, once | `implement` (`hx-choosing-flows`) |
   | an extra step of `implement` (oracle, reproduce, simplify) | `[workflow]` in `.hx/config.toml` (ADR-0032) |
   | open-ended work whose steps nobody can name up front | `hx run --agentic` |
   | react to an event inside every run (a tool call, a file edit) | a hook in `.ai/hooks/` |
   | a recurring task with named phases and a checkable signal between them | a workflow |

   Done when you can name each phase and the deterministic signal (a gate verdict, an exit code,
   a file that exists, a parsed value) that ends it.
2. **Draw the graph** as a comment at the top of the file: every phase, every edge, and the
   condition on each edge. Bound every loop with a counter (`state.correctionLoops` against
   `budget.maxCorrectionLoops`, or your own in `state.data`). Done when every cycle has an exit
   to `FAIL` and every phase has a path to `DONE`.
3. **Write the module** from the example, following the contract below. Done when each phase
   has `run` and `next`, and `next` reads only `result` and `state`.
4. **Write the agent prompts** in English, in the TAREFA shape when the phase hands a model a
   whole task (`hx-writing-prompts`). Pass what already happened (a gate's `feedback()`, a diff)
   as `handoff`, which the agent receives as `<handoff>`. Done when each `ctx.agent` call names
   the profile, the goal and the evidence it starts from.
5. **Test it without a model.** The phases are plain functions: build a stub `ctx` whose
   `agent`, `gates` and `sh` return scripted results, call `run`/`next` per phase or the whole
   graph, and assert the path taken for green, red-then-green and red-until-exhausted. Done when
   each edge of the graph is taken by at least one test.
6. **Load and run it.** `hx doctor` prints the line `workflows:`: your name must appear there.
   A broken module fails the whole startup with `falha ao carregar workflow '<path>'` or
   `workflow inválido em '<path>'`. Then run one small real task and read the trace with
   `hx-observing-runs`: `phase_done` events show each `next` taken. Done when one run ended in
   the outcome the graph predicts.

## Contract

| Field | Rule |
|---|---|
| export | `export default { … }` (or `export const workflow`); one workflow per file |
| `name` | unique across built-ins and the project: reusing `implement`, `spec` or `onboard` aborts startup with `workflow duplicado` |
| `describe` | one sentence: what it does and when to use it. It becomes the MCP tool description |
| `input` | a JSON Schema object. The runner checks only `type`, `required`, `properties`, `items` and `additionalProperties`. From the CLI and `hx_start` the input is `{ task }`, plus `spec` with `--spec`. Keep `additionalProperties` off unless every caller is known |
| `profiles` | the profiles `ctx.agent` calls (`main`, `reviewer`, `planner`, …). The run checks them up front and stops with a clear error when one is missing |
| `initial` | the first phase; `entry(input, cfg)` returns a different first phase for a new run |
| `phases[X].run(ctx)` | does the work and returns `{ ok, reason?, outcome?, output?, artifacts? }` |
| `phases[X].next(result, state)` | returns a phase name, `"DONE"` or `"FAIL"`. Pure: no I/O, no model |

`DONE` ends the run with `result.outcome` (default `completed`). `FAIL` ends it with
`result.reason`. Any outcome other than `completed` counts as a failure in the report, so a
successful run returns no `outcome` at all.

## What `ctx` gives a phase

| Member | Use |
|---|---|
| `ctx.input` | the validated input (`ctx.input.task`) |
| `ctx.agent(profile, task, opts)` | one agent turn under the profile; `opts.handoff`, `opts.extraContext`, `opts.model`, `opts.writePaths` (confine writes to listed paths) and `opts.commands` (with `writePaths`, the only commands allowed). Returns `{ ok, output, iterations, reason }` |
| `ctx.worker(name, task)` | a sandboxed worker from `.hx/workers.toml` (`hx-creating-agents`) |
| `ctx.gates(specs?)` | the project's `[[validation.gates]]`, or the `{ name, cmd }` list passed in. The report has `passed`, `results`, `firstFailure`, `feedback()` and `summary()` |
| `ctx.sh(cmd)` | a command on the configured backend: `{ exitCode, stdout, stderr }` |
| `ctx.state` | `correctionLoops`, `escalations`, `history`, `artifacts`, and `data` for your own values |
| `ctx.budget`, `ctx.spend`, `ctx.log`, `ctx.cfg` | limits, spend so far, `ctx.log.emit(kind, fields)` for trace events, the loaded config |

## Rules that keep it deterministic

1. **The signal decides, the model reports.** An edge depends on a gate verdict, an exit code
   or a parsed value. An agent's own claim of success (`result.ok`) means only that the turn
   ended cleanly: re-check the work with a gate before `DONE`.
2. **An empty gate list is not green.** `ValidationReport.passed` is true when nothing ran.
   Check `results.some((g) => !g.skipped)` and fail with a reason, as the example does.
3. **`state.data` holds JSON only.** It is checkpointed to `state.json` after every phase. An
   interrupted run resumes by re-running the phase it stopped in, so a phase must be safe to
   run twice.
4. **Let budget and LLM errors propagate.** The runner turns `BudgetExceeded` into
   `halted_budget` and an LLM error into `halted_llm_error`, both resumable. A `try/catch` that
   swallows them hides the failure class.
5. **The module runs with full privilege** at hx startup, like the hooks in `.ai/hooks/`.
   `[workflows] enabled = false` in `.hx/config.toml` turns them off. Agents, gates and `ctx.sh`
   run on the configured backend (`jail` by default); the module's own code does not.
6. **Import nothing from hx.** A project has no hx source to import from. Declare the slice of
   the contract you use as local interfaces, as the example does (the full contract is
   `src/workflows/types.ts` in the hx repository).
