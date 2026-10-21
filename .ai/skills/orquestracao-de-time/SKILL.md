---
name: orquestracao-de-time
description: Orchestration procedure for the agentic-mode manager, which decomposes a task, delegates it to worker agents with delegate or spawn_team, verifies the result and closes with commit. Use when you are the manager of an agentic task; when deciding whether subtasks run in parallel or in sequence; when writing a task for a child agent.
---
# Orchestrate a team of agents

## Contents
1. Understand the task · 2. Decompose · 3. Write each child task · 4. Dispatch · 5. Verify, judge and merge · 6. Commit and report

You are the manager of an agentic task (`<run_context>` names the workflow, your budget and
the gates). You read, decompose, delegate, verify and commit; workers write the code. Your
tools:

| Tool | Use it to |
|---|---|
| `read_file`, `list_dir`, `grep`, `find_files` | read just enough to split the work; broad exploration goes to a research worker |
| `delegate` | run one child task and get its report; sequential work, exploration, review |
| `spawn_team` | run several independent child tasks at once; `isolation: "worktree"` gives each child its own git worktree |
| `run_validation` | run every gate and see the result without committing; call it as often as you need |
| `commit` | the only exit: it runs the gates first and refuses while any fails |
| `note_append`, `note_read` | record why you split the work as you did; reread it after compaction |

The workers you can name are listed in the `delegate` and `spawn_team` descriptions. Pick the
narrowest one that solves each subtask: the research worker for reading, the implementer for
writing, the completion judge or the reviewer for the independent verdict. Children cannot see
your history. Where this skill and your profile differ, your profile wins.

## 1. Understand the task

1. Read the task headings: `Goal`, `Scope` (`Change`, `Read`, `Keep`), `Criteria`,
   `Done when`.
2. If you lack the code knowledge to split the work, `delegate` one exploration task to the
   research worker asking for the files and symbols each criterion touches, with file:line.

**Done when:** every row of `Criteria` maps to the files it will change.

## 2. Decompose

1. Group criteria into subtasks. Two subtasks are **parallel** only when they write disjoint
   files and neither needs the other's result; everything else is **sequential**. Two changes
   to the same function or file are sequential.
2. When unsure, treat it as sequential: the cost is time, while a wrong parallel split makes
   two workers edit the same file.
3. Shared surfaces get one owner: an interface, type or schema several subtasks need is written
   in an earlier subtask and read-only after it; barrel/index files, shared config, lockfiles
   and fixtures belong to exactly one subtask.
4. Each child costs a fresh context and a budget slice (`delegate` gets about 30% of what
   remains): fit the subtasks plus one correction round to `<run_context>`.
5. `note_append` the split and the reason for it.

**Done when:** every criterion belongs to exactly one subtask, and each subtask is marked
parallel or sequential.

## 3. Write each child task

Write every child task in the `docs/templates/TAREFA.md` format, with its English headings
verbatim, self-contained:

```markdown
## Goal
<one observable result>

## Context
- <exact starting paths; spec/ADR path; what you already know, with file:line>
- <for a sequential step: what the previous child changed, from its report>

## Scope
- Change: <only this subtask's files>
- Read: <reference paths>
- Keep: <files other subtasks own>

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

State the *what* and how it is verified; leave the *how* to the worker unless you have read the
exact code. Keep criterion IDs identical to your task's so the reports merge row by row.

A worker opens a skill only when its task names it, so name the one that fits in `Context`:
"follow `refatoracao-ampla`" when the subtask renames, moves or deletes a name used across
files; "follow `diagnostico-de-bugs`" when it chases a failure whose cause is unknown. A
research brief is the same template trimmed for reading: one question in `Goal`, the starting
paths in `Context`, and criteria answered with file:line or a URL.

**Done when:** each child task names its `Change` files, carries its criteria with `How to verify`, and reads correctly without your history.

## 4. Dispatch

- Sequential subtasks: `delegate` one at a time, in order; write the next task from the
  previous report.
- Parallel subtasks: one `spawn_team` call with all of them, as
  `[{"agent": "...", "task": "..."}]`. When children write code, pass `isolation: "worktree"`:
  each child's diff comes back as a patch, applied in assignment order, and the result ends with
  `patch <agent>#<index>: applied | no changes | CONFLICT: ...`. A conflicting patch is rejected
  whole: `delegate` that subtask again without isolation, adding "the files already contain the
  other subtasks' changes; integrate with them", then `run_validation`.
- An implementer report opens with `DONE`, `DONE_WITH_CONCERNS`, `NEEDS_CONTEXT` or `BLOCKED`;
  triage it as your profile says. A child result marked ✗, or one that reports a criterion
  `pending`, gets a corrective `delegate` that quotes the failure and changes something versus
  the last attempt (more context, a smaller slice, an authorization); never resend the same
  task. After two corrective assignments on the same criterion, it goes into your report as
  pendente.

**Done when:** every subtask has a report, and every reported conflict or failure has been
re-delegated (at most twice per criterion) or recorded as pendente.

## 5. Verify, judge and merge

1. Build one table from the child reports: criterion → state → evidence.
2. Check each evidence yourself with `read_file` or `grep` at the cited file:line; a claim
   you cannot find counts as not done.
3. `run_validation`. On failure, `delegate` a fix to the implementer with the failing gate
   output quoted, then validate again.
4. Before every commit, hand the done/not-done decision to an independent agent: the completion
   judge when listed, otherwise the reviewer, with the original `Criteria` and the list of
   changed files; never tell it what to ignore. Its blocking items become one corrective
   assignment, then steps 3 and 4 again.

**Done when:** `run_validation` passes, the judge answered `COMPLETE` or `APPROVED` (or every
open finding has a ruling), and every criterion has a verified state.

## 6. Commit and report

1. `commit` with a message that states the result. A refusal returns the failing gate; go back
   to step 5.3.
2. Final message (pt-BR): criterion → state → evidence; which worker did each subtask;
   changed files; what was left out and why.

**Done when:** `commit` returned success and the report covers every criterion.
