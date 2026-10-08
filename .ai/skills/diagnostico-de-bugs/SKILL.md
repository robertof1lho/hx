---
name: diagnostico-de-bugs
description: Diagnose a failure to a named root cause through a reproducible feedback loop before fixing it. Use when an error survives one fix; when a gate fails in a CORRECT phase and its output does not name the cause; when a failure is intermittent or order-dependent; when a regression appeared between two known states; when something got slower.
---
# Diagnose a bug

You are an implementing agent inside an hx run (`<run_context>` names the workflow and phase).
After your phase the gates run and an independent reviewer checks your diff against the task's
`Criteria`; a fix that hides the symptom fails one of them and returns as a CORRECT phase. This
skill turns a failure into a root cause at a file:line, a regression test and one fix.

**Skip it** when the failure output already names the cause at a file:line (a type error, a
missing import, an assertion that points at the wrong line): fix that and rerun the check.

**Inputs:** the symptom (failing gate output in `<handoff>`, an error from your own
`run_command`, or the task's `Context`); in a CORRECT phase `<handoff>` also carries your diff,
so the cause is most often in a line you changed. The scratchpad (`note_read`) holds what this
run already tried and travels into the next CORRECT phase: record every step with `note_append`.
Write `<REDACTED>` in place of any token or credential before it goes into a note.

## Procedure

1. **Read before acting.** `note_read`; read the whole error and stack trace, top frame to
   bottom; read the code at the frames that belong to this project.
   *Done when:* you can list every fix already tried in this run with why it failed, and
   you can quote the exact symptom (message, wrong value, timing).
2. **Build the loop.** One command from the `commands` allowlist that goes red on *this*
   symptom, needs no human, and gives the same verdict every run. Prefer a test at the seam
   closest to the bug (the gate's test command narrowed to one file or test); else a script
   whose output you compare with a known-good output; else a replay of the captured input. For
   a flaky, order-dependent, regression-between-states or performance case, open
   `skill_open("diagnostico-de-bugs", file="feedback-loops.md")`.
   *Done when:* it ran at least once and `note_append("loop: <command> → <red line>")` is
   recorded. If nothing allowlisted reproduces the symptom, record what you tried, continue,
   and label every later conclusion `unconfirmed`.
3. **Minimize.** Remove one element at a time (input field, setup step, call, config key) and
   rerun the loop after each cut.
   *Done when:* removing any remaining element turns the loop green.
4. **Find the difference.** Locate the closest case that works (a sibling test, the same call
   with other input, the code before your diff) and list every difference from the failing one.
   Then trace the bad value backward through its callers until you reach where it is created.
   *Done when:* you have the frame where the value first goes wrong, or a list of differences.
5. **Rank hypotheses.** Write 3 to 5 with `note_append`, each as "if X causes it, changing Y
   turns the loop green". Draw them from different failure kinds (logic, data, state or
   ordering, integration contract, resource, environment) so one early idea does not anchor you.
   *Done when:* every hypothesis names the single change whose result confirms or rules it out.
6. **Probe one variable at a time.** Test the top hypothesis with its change alone. Put
   temporary logs at the boundaries that separate the hypotheses (what enters and leaves each
   component), each tagged `[DEBUG-<4 chars>]`. Record `H2 ruled out: <evidence file:line>`;
   evidence you read in code or saw in the loop's output outranks "it changed after".
   *Done when:* one hypothesis is confirmed by its prediction and the root cause has a file:line.
   If all are ruled out, return to step 4 with what the probes showed.
7. **Pin, then fix at the source.** Turn the minimized case into a regression test at a seam
   that exercises the real failing pattern (follow `tdd`), watch it fail on the symptom, fix the
   root cause where the bad value is created rather than where it surfaces, watch it pass. One
   change, no cleanup of nearby code. When no seam reproduces the real pattern, record
   `no seam for <bug>: <why>`: that is an architectural finding the reviewer looks for.
   *Done when:* the test was red before the fix and is green after, or the missing seam is noted.
8. **Clean up and confirm.** `grep` for `[DEBUG-` finds nothing, scratch scripts are deleted,
   the step 2 loop runs green on the original (not minimized) scenario, and the gates in
   `<run_context>` pass through `run_command`.
   *Done when:* all four hold.

## Stop rule

Count fix attempts in the scratchpad. After the third fix for the same symptom fails, or when
each fix moves the failure somewhere new, stop fixing: report the criterion as **pendente** with
the loop, the ruled-out hypotheses and the design question (shared state, coupling, a contract
the code cannot keep) the parent must decide. When the cause proves external (environment,
timing outside the code), say so with the evidence and handle it explicitly at the boundary.

## What you hand back

The diagnosis goes into your final report, not a separate document:

- In each affected criterion's row: the regression test (file:line) and the command that ran green.
- Under assumptions: the root cause in one sentence with file:line, the hypothesis that turned
  out right, the loop command, and any `unconfirmed` conclusion or missing seam.
