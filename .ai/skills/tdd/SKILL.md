---
name: tdd
description: Test-driven development with the red-green-refactor cycle. Use when building a new feature or fixing a bug in a test-first way.
---
# TDD: red → green → refactor

The cycle is short on purpose: a failing test, the minimum code to pass, repeat. This
procedure exists so that tests survive refactorings — if they break every time you
reorganize code without changing behavior, the problem is not the code, it is the
test.

Before exploring the repository: if `.ai/skills/modelo-de-dominio/CONTEXT.md` exists,
read it — test and function names must use the vocabulary from there, not synonyms.

## What a good test is

A test verifies behavior through a public interface, never an implementation detail.
If you rewrite the entire implementation without changing what it promises, the test
should not notice. A good test name is a specification sentence: "accepts checkout
with a valid cart" says exactly which capability exists.

## Seam: where the test lives

A seam is the public boundary you observe without opening the box: an exported
function, an endpoint, a CLI command. **Only test at seams agreed in advance.** Before
writing any test, write the list of seams that will be tested and confirm it with
whoever requested the task (or record the decision with `note_append` if there is no
human around). This avoids spending effort testing every detail instead of the
critical paths.

## Anti-patterns — stop if you recognize one of these

- **Coupled to implementation** — the test mocks an internal collaborator, calls a
  private method, or checks through a side channel (queries the database instead of
  using the public interface). Symptom: breaks on refactor even with no behavior
  change.
- **Tautological** — the assertion recomputes the expected value the same way the code
  produces it (`assert sum(a, b) == a + b`). The expected value must come from an
  independent source: a known literal, a worked example done by hand, the
  specification.
- **Horizontal slicing** — writing all the tests first and all the implementation
  after. This tests the imagined *shape* of the behavior, not the real behavior. Work
  in vertical slices: one test → one minimal implementation → repeat. Each slice is a
  tracer bullet that reacts to what the previous cycle taught.

## Cycle rules

1. **Red before green.** Write the failing test first. Only then write the minimum
   code to make it pass — no anticipating future tests.
2. **One slice at a time.** One seam, one test, one minimal implementation per cycle.
3. **Refactoring is not part of the red-green cycle.** It happens afterward, in review
   (`revisao-dois-eixos`), not mixed with the implementation.
