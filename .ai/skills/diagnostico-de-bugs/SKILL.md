---
name: diagnostico-de-bugs
description: Disciplined loop for hard bugs and performance regressions. Use when the normal fix fails more than once or the bug is intermittent.
---
# Diagnosing hard bugs

Discipline in phases. Only skip a phase with an explicit justification recorded via
`note_append`. If you catch yourself reading code to form a theory before you have a
command that reproduces the bug, stop — that is exactly the shortcut this skill exists
to avoid.

## Phase 1 — Build a feedback loop

**This is the part that matters.** The rest is mechanical. With a tight success/failure
signal that goes red specifically on this bug, bisection, hypothesis and
instrumentation resolve themselves. Without it, reading code does not help.

Ways to build one, roughly in this order of preference:
1. A test that fails at the seam closest to the bug (unit, integration, end-to-end).
2. A CLI/HTTP script against the current behavior, compared to a known output.
3. Replaying a captured input (payload, request, event) isolating the failing stretch
   of code.
4. Bisection loop: if the bug appeared between two known states (commit, version),
   automate "go back to state X, check, repeat" — it becomes `git bisect run`.
5. Differential loop: run the same input on the old and the new version, compare the
   output.

Tighten the loop after you have it: faster (avoid unnecessary setup), more specific
(assert on the exact symptom, not on "it didn't break"), more deterministic (pin time,
seed, network/disk isolation). A flaky 30s loop is worth almost nothing; a
deterministic 2s one is a real advantage.

**Intermittent bug:** the goal is not clean reproduction, it is a higher reproduction
rate. Run the trigger repeatedly, increase stress, narrow time windows. A bug that
fails 1% of the time is not debuggable; one that fails 50% is.

**Phase 1 completion criterion:** you have ONE command (script, test, call) that has
already run at least once, whose output you recorded, and that is: able to go red
specifically on this bug, deterministic, fast, runnable without a human. Without that,
do not move on to Phase 2.

## Phase 2 — Reproduce and minimize

Run the loop, confirm the symptom is the same one that was reported (not a similar
one). Then reduce the input to the smallest scenario that still goes red — cut one
thing at a time, rerunning after each cut. Stop when every remaining element is
necessary (removing it makes the loop go green). This shrinks the hypothesis space of
Phase 3 and becomes the regression test of Phase 5.

## Phase 3 — Hypothesize

Generate 3 to 5 ranked hypotheses BEFORE testing any of them — a single hypothesis
just anchors on the first plausible guess. Each hypothesis must be falsifiable: "if X
is the cause, then Y should eliminate the bug." If you cannot formulate the
prediction, it is a guess, not a hypothesis.

## Phase 4 — Instrument

Each probe maps to a specific prediction from Phase 3. Change one variable at a time.
Prefer a debugger/REPL over logging; if you use logging, mark each line with a unique
prefix (`[DEBUG-xxxx]`) so that cleanup at the end is a single `grep`. For a
performance regression, measure before theorizing: establish a baseline and bisect.

## Phase 5 — Fix and test the regression

Write the regression test BEFORE the fix, but only if a correct seam exists for it —
one that exercises the bug's real pattern, not a simplification that gives false
confidence. If no correct seam exists, that IS the finding: record that the
architecture is preventing you from pinning this bug and flag it for architectural
review after the fix.

## Phase 6 — Cleanup

Before declaring it done: the original reproduce no longer reproduces; the regression
test passes (or the absence of a seam was documented); all `[DEBUG-...]`
instrumentation was removed; the correct hypothesis is recorded in the task summary
(via `note_append`) for whoever debugs the next similar bug.
