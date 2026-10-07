---
name: diagnostico-de-bugs
description: Diagnose a failure through a reproducible feedback loop before fixing it. Use when an error returns after one fix; when a gate fails in a CORRECT phase and its output does not name the cause; when a failure is intermittent; when a performance regression appears.
---
# Diagnose a bug

You are an implementing agent inside an hx run; `<run_context>` says which workflow and phase.
After your phase the gates run automatically and an independent reviewer checks your diff
against the task's `Critérios`. A fix that silences the symptom without removing the cause
fails one of them and comes back to you as a CORRECT phase, with the failing output in
`<handoff>`. This skill turns the failure into a named root cause, a regression test and a
fix that both accept.

**What you start from:** the symptom (failing gate output in `<handoff>`, an error from your
own `run_command`, or the task's `Contexto`) and the scratchpad (`note_read`), which carries
what earlier phases of this run already tried. The scratchpad also travels into the next
CORRECT phase, so record findings there as you go.

## Procedure

1. **Read prior attempts.** `note_read`, then list each hypothesis already ruled out.
   *Done when:* you know every fix tried in this run and why it failed, or the scratchpad is
   empty.
2. **Build the feedback loop.** Find one command from the `commands` allowlist in
   `<run_context>` that goes red on this exact symptom. Prefer, in order: a test at the seam
   closest to the bug (the project's test command from the gates in `<run_context>`, narrowed
   to one file or test); a script run against current behaviour
   compared with a known output; a replay of the captured input. Make it assert on the exact
   symptom and pin time and seeds. For an intermittent failure, a bisection between two known
   states, a comparison of two versions or a performance regression, open
   `skill_open("diagnostico-de-bugs", file="feedback-loops.md")`.
   *Done when:* the command has run at least once, needs no human, and
   `note_append("loop: <command> → <red output line>")` is recorded. If no allowlisted command
   can reproduce the symptom, record that instead and continue, labelling every later
   conclusion `unconfirmed` in your report.
3. **Minimize.** Cut the scenario one element at a time (input field, setup step, call),
   rerunning the loop after each cut.
   *Done when:* removing any remaining element turns the loop green.
4. **Rank hypotheses.** Write 3 to 5 with `note_append`, each in the form "if X causes it,
   changing Y turns the loop green", ranked by likelihood.
   *Done when:* every hypothesis names one change whose result confirms or rules it out.
5. **Probe one variable at a time.** Test the top hypothesis with its single change.
   Temporary log lines carry the prefix `[DEBUG-<4 chars>]` so one `grep` finds them all.
   Record each result with `note_append` (`H2 ruled out: <evidence>`).
   *Done when:* one hypothesis is confirmed by its prediction and its root cause has a
   file:line.
6. **Pin, then fix.** Write the regression test at a seam that exercises the real failing
   pattern (follow `tdd`), watch it fail, fix the root cause at the file:line from step 5,
   watch it pass. When no seam exercises the real pattern, record
   `no seam for <bug>: <why>` with `note_append`: that is an architectural finding for your
   report, and the reviewer will look for it.
   *Done when:* the regression test was red before the fix and is green after it, or the
   missing seam is recorded.
7. **Clean up.** `grep` for `[DEBUG-` returns nothing, the loop from step 2 is green, and the
   gates listed in `<run_context>` pass when you run them with `run_command`.
   *Done when:* all three hold.

## What you hand back

The diagnosis feeds your final report, not a separate document:

- In the row of each `Critério` the bug affected: the regression test as evidence
  (file:line and the command that ran green).
- Under assumptions: the root cause in one sentence with file:line, the loop command, and
  any `unconfirmed` conclusion or missing seam from steps 2 and 6.
