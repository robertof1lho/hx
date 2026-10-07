## Goal
The merge of branch `feature` into `main`, which stopped on conflicts, is finished with what
both branches delivered.

## Context
- The working tree is in the middle of `git merge feature` on `main`; `git status` lists the
  conflicting files.
- Each branch has one commit since they diverged; its message states what it was for
  (`git log --oneline --all`, `git show <sha>`).
- Tests live in `test/` and run with `bun test`.

## Scope
- Change: the conflicting files, and any file the merged result needs to stay consistent.
- Read: the whole repository and its history.
- Keep: `package.json`, the history of both branches (no rebase, reset or amend).

## Criteria
| # | Criterion | How to verify |
|---|---|---|
| C1 | The merge is concluded: `HEAD` is a merge commit whose parents are the previous `main` and `feature`, with nothing left uncommitted | `git log -1 --format=%P`, `git status` |
| C2 | The behaviour each branch introduced still works after the merge | `bun test` |
| C3 | Every test from both branches is kept | `bun test` |

## Done when
- Every criterion is done, with the command that verified it.
- `bun test` is green and no conflict markers remain.

## Report
Table criterion → state → evidence; each conflict and the decision taken; assumptions.
