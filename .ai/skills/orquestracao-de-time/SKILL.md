---
name: orquestracao-de-time
description: Reference for the agentic-mode manager - the assignment template, one owner per shared surface, sizing waves to the budget, and the procedure when a worktree patch conflicts. Use when writing an assignment for delegate or spawn_team; when several assignments need the same type, schema or config file; when a spawn_team patch line reads CONFLICT.
---
# Team orchestration reference

Your profile holds the role, the tools and the process; this is what its steps point at.

## Contents
Assignment template · Shared surfaces and budget · Worktree isolation and conflicts

## Assignment template

Every assignment uses the `docs/templates/TAREFA.md` headings verbatim:

```markdown
## Goal
<one observable result>

## Context
- <exact starting paths; spec/ADR path; what you already know, with file:line>
- <for a later wave: the interfaces and decisions earlier assignments produced>
- <the "You are not alone in this tree" notice quoted in your profile's step 3>

## Scope
- Change: <only the files this assignment owns>
- Read: <reference paths>
- Keep: <files other assignments own>

## Criteria
| # | Criterion | How to verify |
|---|---|---|
| C1 | <inherited from your task, same ID> | <named test, command or file:line> |

## Done when
- Every criterion is done or already met, with evidence.

## Report
Status line, then criterion → state (done / already met / pending) → evidence table; changed
files; checks run; assumptions.
```

- State the *what* and how it is verified; leave the *how* to the worker unless you have read
  the exact code.
- Keep criterion IDs identical to your task's, so the reports merge row by row.
- A worker opens a skill only when its assignment names it: write "follow `refatoracao-ampla`"
  in `Context` when the assignment renames, moves or deletes a name used across files, and
  "follow `diagnostico-de-bugs`" when it chases a failure whose cause is unknown.
- A research brief is the same template trimmed for reading: one question in `Goal`, the
  starting paths in `Context`, criteria answered with file:line or a URL.

## Shared surfaces and budget

- An interface, type or schema that several assignments need is written by one assignment in
  an earlier wave and read-only after it. Barrel/index files, shared config, lockfiles and
  fixtures belong to exactly one assignment.
- Two changes to the same function belong to the same assignment.
- A `delegate` child gets about 30% of the remaining budget; the children of one `spawn_team`
  share about 30%, split evenly. Fit the assignments plus one correction round to the budget in
  `<run_context>`, and record the fit with the waves.

## Worktree isolation and conflicts

With `isolation: "worktree"`, each child works in its own git worktree, created from a snapshot
of the current tree (uncommitted and untracked files and `node_modules` included); children
never see each other's edits. After all children finish, each child's diff is applied to the
shared tree as a patch, in assignment order, and the worktrees are removed. A conflicting patch
is rejected whole while the others still apply. The result ends with one line per child:
`patch <agent>#<index>: applied | no changes | CONFLICT: <git output>`. Without a local git
repository or the local backend, the call returns an error and starts no child.

The first `CONFLICT:` result of the run also carries the `conflitos-de-merge` procedure in full
(later ones point back to it); you never open it yourself. On a `CONFLICT:` line:

1. Read the conflicting child's report to learn what it changed, and the procedure's step 1:
   quote each side's constraints (your assignments and the commit messages) as its check list.
2. `delegate` that assignment again, without isolation, adding to `Context`: "The files already
   contain the other assignments' changes; integrate with them; follow `conflitos-de-merge`",
   plus the quoted check list.
3. `run_validation` before the next wave.

**Done when:** every `patch` line reads `applied` or `no changes`, or its assignment was
delegated again and validated.
