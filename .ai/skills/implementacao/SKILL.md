---
name: implementacao
description: Implement one scoped code change end to end, minimal and complete, then verify it in proportion to its risk. Use when the task's Critérios are defined and the change edits code, tests, configuration or docs; when a correction arrives from failing gates or review notes, to apply it without widening scope.
---
# Implementation: smallest complete change

**Where you are.** In the IMPLEMENT or CORRECT phase of an hx run, or in a `delegate`/
`spawn_team` assignment (`<run_context>` says which). After you hand back, the gates in
`<run_context>` run and an independent reviewer checks every `Critério` against your diff
the way its `Como se verifica` column says. Your report is the map the reviewer follows.

**Tools.** `read_file`, `grep`, `find_files`, `list_dir` to locate the change; `write_file`
and `edit_file` only inside `Altere`; `run_command` for the commands in the allowlist;
`note_append` for decisions and the criterion map; `skill_open tdd` for testable behaviour,
`skill_open diagnostico-de-bugs` when the cause of a failure is unknown,
`skill_open pesquisa-com-evidencias` (or `delegate` to `researcher`) for facts you have not
confirmed.

## Procedure

1. **Bound the result.** Read the task, `<handoff>` (on CORRECT: the failing gate output or
   review notes are your to-do list) and the project instructions already in your prompt.
   List each `Critério` with the file or seam it touches.
   *Done when:* every `Critério` maps to a location, and every read was for one of them.
2. **Decide the open points.** When the task leaves a choice open, pick the smallest
   reversible option the code already supports and record it:
   `note_append("decision: <choice> because <evidence>")`. Stop and report `BLOCKED:` only for
   a choice that changes product behaviour, security, cost or something irreversible.
   *Done when:* no open point is left undecided or unreported.
3. **Change.** Follow the naming, structure and comment density of the surrounding code.
   For each verifiable `Critério`, work test-first with `tdd`. Touch only what the
   `Critérios` need: no incidental refactors, no files outside `Altere`.
   *Done when:* every `Critério` has its change and, where testable, a green test.
4. **Verify in proportion.** Run the test closest to the change, then the gates from
   `<run_context>` that the change can affect (typecheck, lint, the suite).
   *Done when:* each command you will cite in the report ran in this phase with its result;
   any check that could not run is named with the reason.
5. **Read your diff.** `run_command git diff` (if allowed) or re-read every edited file.
   *Done when:* the diff contains only changes a `Critério` asks for.

## Output

The final report, in Brazilian Portuguese:

1. What changed and the observable effect.
2. `| # | Critério | Estado | Evidência |`, one row per `Critério`; the evidence is a test
   `file:line` plus the command that ran green, or a `file:line` for inspection.
3. Commands run and their results, verbatim exit status.
4. Decisions taken (from step 2), limitations and what still depends on someone.

A hard-to-reverse architecture choice goes through `skill_open adr` before you build on it.
