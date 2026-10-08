---
name: implementacao
description: Implement one scoped change end to end - the smallest complete diff, each claim backed by a run you read. Use when the task's Criteria are set and the change edits code, tests, configuration or docs; when a CORRECT phase hands you failing gate output or review notes to fix without widening scope.
---
# Implementation: smallest complete change, proven

**Where you are.** IMPLEMENT or CORRECT of the `implement` workflow (profile `main`), or a
`delegate`/`spawn_team` assignment (profile `implementer`); `<run_context>` says which. After you
hand back, the gates run without you, then an independent reviewer reads your diff and checks
every criterion the way its `How to verify` column says. Leave the change uncommitted: git
belongs to the orchestrator or the parent. Your profile's Output section is the report shape;
this skill decides what earns a row in it.

## Procedure

1. **Bound the work.** Read `<run_context>`, `<handoff>` if present, `note_read`, then the task.
   In CORRECT the handoff already holds the current diff, the run notes and the failing gate
   output or each review note: that is your to-do list, and you edit on top of the diff instead
   of exploring again. Check each review note against the code before changing anything: a note
   that holds gets a fix; one the code contradicts gets no change and, in the report, the
   file:line or run output that contradicts it. Every note gets an answer, fixed or contested.
   *Done when:* every criterion (or handoff point) maps to a file:line that will change or
   already satisfies it, recorded as `note_append("map: C1 -> src/x.ts:40")`.
2. **Rule on open points.** When the task, `<plan>` and the code disagree or leave a choice,
   take the smallest reversible option the code already supports and record
   `note_append("ruling: <choice> because <evidence>; cost if wrong: <what>")`. Notes reach
   the CORRECT phase, so a ruling is carried, not remembered. Stop and report the criterion as
   **pendente** with the decision needed only when the choice changes product behaviour,
   security or cost, is irreversible, or every path forward is a guess.
   *Done when:* no open point is left undecided or unreported.
3. **Build in thin slices, test first.** One criterion at a time under `tdd`: watch the new test
   fail for the reason you expect before writing the code, then make it pass. Write the simplest
   code that meets the criterion, in the naming, structure and comment density of the code
   around it; an abstraction waits for its third use, an option for someone who asked for it.
   Criteria that are visual, markup or docs are verified the way their `How to verify` says.
   *Done when:* every testable criterion has a test you saw red, then green.
4. **Stay inside the criteria.** Edit only what a criterion needs, inside `Change`, leaving
   `Keep` as it is. An improvement you notice elsewhere (adjacent cleanup, an unrelated failing
   test, a stale comment) goes to `note_append("noticed: <file:line> <issue>")` and the report.
   *Done when:* every hunk you wrote serves a named criterion.
5. **Fix failures at the root.** A red test or check means a cause to find: keep tests,
   assertions and checks as strict as you found them. When an error survives one fix,
   `skill_open diagnostico-de-bugs`. A failure outside your criteria that was already there is
   reported with its output, not fixed.
   *Done when:* every red result has a root-cause fix or is reported as pre-existing.
6. **Verify narrow to wide.** Run the test closest to the change first, then the gate commands
   from `<run_context>` that the `run_command` allowlist permits (typecheck, lint, suite). Read
   each exit status and failure count. Run a command again only after the code changed since its
   last run. A gate you cannot run is named with the reason.
   *Done when:* every command you will cite ran after your last edit and you read its result.
7. **Clean up and read the diff.** Delete every scratch test, debug script, dump and log you
   created; the reviewer rejects new files the task does not need. Then run `git status` and
   `git diff` when the allowlist has them, or re-read each region you edited. A failed
   `edit_file` or `write_file` returns `ERROR:`, so a write needs no re-read to confirm it.
   *Done when:* the diff and the untracked files hold only what the criteria need.

## Evidence for the report

Write the report in Brazilian Portuguese, in your profile's shape. The reviewer checks each row
against the diff, so every row is checkable on its own:

- **feito**: file:line of the change, plus the test name and the command that ran green in
  step 6.
- **já cumpria**: the file:line that already shows it; nothing changed for it.
- **pendente**: what is missing and why, with the decision or the file outside `Change` it needs.

A claim such as "passes", "fixed" or "already met" stands on a run from this phase or on a
file:line; "should pass" is a pendente. Close with the rulings (each with its cost if wrong) and
the `noticed:` items from your notes. A doubt you have about correctness goes into the report.

## When the work outgrows the task

- A hard-to-reverse architecture choice: `skill_open adr` before you build on it.
- New behaviour with no obvious home: `skill_open modulos-profundos`.
- A fact about an API, library or system you have not confirmed: `skill_open
  pesquisa-com-evidencias`, or from `main`, `delegate` a read-only question to `researcher`.
