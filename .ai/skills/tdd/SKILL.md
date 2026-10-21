---
name: tdd
description: Drive a change test-first through red-green-refactor, one criterion at a time. Use when a criterion of the task describes verifiable behaviour; when fixing a bug, to pin it with a failing regression test before the fix.
---
# TDD: red → green → refactor

**Where you are.** In the IMPLEMENT or CORRECT phase of a task (`<run_context>` says
which). When you finish, the gates in `<run_context>` run automatically (the test suite is one
of them), and then an independent reviewer checks each criterion the way its
`How to verify` column says: when that column names a test, the reviewer looks for that
test and checks that it asserts the criterion. The tests you write here are that evidence.

**Tools.** `grep` and `find_files` locate existing tests and the seam; `read_file` reads
them; `write_file` and `edit_file` write tests and code inside the task's `Change` scope;
`run_command` runs the project's test command from the gates in `<run_context>` (also in the
`commands` allowlist), narrowed to one file or test name when its runner supports that;
`note_append` keeps the seam map across compaction and into
a later CORRECT phase. Names in tests and code use the project's domain vocabulary:
`<project_context>` when it is in your prompt, else the glossary the project instructions name.

## Procedure

1. **Map criteria to seams.** A seam is a public boundary you observe without opening the
   box: an exported function, a CLI command, an endpoint. For each criterion with verifiable
   behaviour, pick the seam and the test file; when `How to verify` names a test, use that
   name and file. Mark criteria verified by inspection (markup, docs, config) as such.
   Record the map: `note_append("C1 → test/x.test.ts \"<name>\" @ <seam>")`.
   *Done when:* every criterion is either mapped to one seam and test or marked inspection.
2. **Find the test home.** `grep` the test tree for the seam; reuse the existing file, its
   helpers and its naming.
   *Done when:* you know the file each test goes in and the exact command that runs it.
3. **Red.** Write one test for one criterion, named as a specification sentence ("rejects a
   task without criteria"). Run it targeted.
   *Done when:* it fails on the assertion for the expected reason, not on an import, syntax
   or setup error.
4. **Green.** Write the minimum code that passes it, nothing for future tests. Rerun the file.
   *Done when:* the new test and every other test in that file pass.
5. **Repeat 3 and 4** for the next criterion, one vertical slice at a time.
   *Done when:* every mapped criterion has a green test.
6. **Refactor.** With everything green, remove duplication and fix names inside `Change`,
   leaving the tests unchanged; rerun after each change.
   *Done when:* the same tests pass and no test was edited to make that true.
7. **Full suite.** Run the test gate from `<run_context>` with `run_command`.
   *Done when:* it is green.

**Hand back:** in your final report, each criterion row's evidence is the test file:line and
the command that ran green.

## Reference

A good test checks behaviour through the seam: rewrite the implementation without changing
what it promises and the test still passes. Stop and rewrite a test that shows one of these:

- **Coupled to implementation**: mocks an internal collaborator, calls a private function,
  or checks through a side channel (reads the database instead of the public interface).
  It breaks on refactors that change no behaviour.
- **Tautological**: recomputes the expected value the way the code does
  (`expect(sum(a, b)).toBe(a + b)`). Take the expected value from an independent source: a
  literal, a hand-worked example, the spec.
- **Horizontal slicing**: all tests first, all code after. That tests the imagined shape of
  the behaviour; each red-green slice must react to what the previous one taught.

Bug fix: the regression test is step 3 for the bug's criterion; it must exercise the real
failing pattern, and `diagnostico-de-bugs` step 6 covers the case where no seam does.
