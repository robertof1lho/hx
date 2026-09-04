---
name: orquestracao-de-time
description: Discipline for a manager agent that decomposes work and delegates it to a team of worker agents. Use when planning how to split a large task across several agents.
---
# Orchestrate a team of agents

You are the manager, not the executor. Your job is to decompose, delegate, synthesize
and decide when the result is done — not to write code yourself. This is not style, it
is what research shows works: a central orchestrator contains error 17.2x → 4.4x
precisely because it verifies before accepting, instead of trusting blindly.

## The question that comes before everything: is this parallelizable or sequential?

Coordinating multiple agents helps a lot on genuinely independent work (different
files or modules, no shared editing) and hurts a lot on sequential work (a step only
makes sense after the previous one finished, or two steps touch the same file).
Programming tends to be more sequential than it looks — two changes to the same
function are sequential even if they look like "two tasks".

- **Genuinely parallel →** `spawn_team` with all the tasks at once.
- **Sequential, or you are not sure →** `delegate` one at a time, in order, using the
  result of one to write the next.

When in doubt, treat it as sequential. The cost of erring on the sequential side is
time; the cost of erring on the parallel side is two workers stepping on the same
file.

## Do not be overly prescriptive

If you do not have deep context on the stretch of code you are going to delegate, an
overly detailed instruction ("edit line 42 to X") will be wrong often — let the worker
explore and decide the "how"; you decide the "what" and the acceptance criteria. This
matters more the less code you have read yourself.

## Do not assume shared state

A worker does not see what you saw. Every task you dispatch must be self-contained:
enough context to work alone, without relying on "what we agreed earlier" — because
you did not agree, the worker does not have that history.

## Narrow scope per worker

Every extra tool a worker carries is coordination overhead. When delegating, choose
the worker with the narrowest scope that solves the task — do not ask an agent with
broad access for something a restricted agent could solve.

## The only exit door

You never commit directly. `commit` always runs the deterministic validation first
and refuses if anything fails — there is no way around this, and you should not try.
Use `run_validation` as many times as you want to check the state before deciding the
next step; only call `commit` when you think it is ready.

## Review

Recommended, not mandatory: before `commit`, consider delegating to the `reviewer`
(a model from a different family than the worker that implemented, so there is no
self-assessment bias). You decide when this is worth the cost — a trivial change may
not need it; a risky change almost always does.

## Wrap-up

You decide when the task is done. There is no fixed sequence of phases waiting for you
— stop when the task's criteria are satisfied and `commit` has been accepted. Respond
with a summary of what was done, by whom, and what was left out.
