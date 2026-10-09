---
name: conflitos-de-merge
description: Resolve a git merge, rebase or worktree-patch conflict by reading each side's intent in its commit messages, fixing callers that merged cleanly but break, keeping frozen files intact, and proving it with both sides' tests. Use when `spawn_team` returns `CONFLICT:` for a child; when a merge, rebase or cherry-pick stops on conflicts; when a merge went clean but tests fail.
---
# Merge conflicts: both intents, whole tree

Conflict markers show only where both sides edited the same lines. The expensive mistakes sit
elsewhere: a caller that merged cleanly but uses a name the other side removed, a file one side
declared frozen, a test dropped to get green. This procedure checks those on purpose.

**Where you are.** Most often the `manager` after `spawn_team` with `isolation: "worktree"`: a
`## patches` line `CONFLICT:` means that child's patch was refused whole, so none of it is in
the tree. Also any agent whose `git merge`, `rebase` or `cherry-pick` stopped.

**Tools.** `run_command` for git (only what `<run_context>` allows); `read_file`, `grep`,
`lsp_references` to find uses; `edit_file`; `run_validation` or the gates; `run_inspect` for
what a child changed; `note_append` for every decision; `delegate` to `implementer` when the
resolution needs new code. When a git command you need is not allowed, get the fact another
way (task `Context`, `run_inspect`) and name the gap in the report.

## Procedure

1. **Read each side's intent before editing anything.** Base: `git merge-base HEAD MERGE_HEAD`
   (in a rebase, `HEAD` is the branch you rebase onto and "theirs" is your own commit). Read the
   full message, body included, of every commit on each side:
   `git log --format='%h %s%n%b' <base>..HEAD` and the same for `MERGE_HEAD`; when
   `<run_context>` has `<merge_in_progress>`, those messages are already there. For a `CONFLICT:`
   child, read its assignment. With `note_append`, write per side one goal line and every
   constraint quoted verbatim: "no alias", "removed on purpose", "already applied", "do not
   edit", "every caller uses X".
   *Done when:* each side has a goal line and a quoted constraint list (possibly empty). If no
   intent source is readable for a side, report that instead of guessing.
2. **List each side's shape changes.** `git diff --name-status -M <base> HEAD` and the same for
   `MERGE_HEAD`: renames, moves, deletions, new files. Add every symbol whose name, module or
   signature changed, and every file a constraint freezes.
   *Done when:* you hold two lists: old names/paths/signatures that no longer exist, and frozen
   files.
3. **Resolve the marked hunks.** See base against each side with `git diff :1:<f> :2:<f>` and
   `git diff :1:<f> :3:<f>`. Per hunk, decide the behaviour first, then write the code:
   - different goals: keep both, each addition in a sensible order;
   - same question, two answers: pick one by the constraints and the task's `Criteria`, never a
     hybrid neither side wrote; record the dropped side with `note_append`;
   - one side edited code the other moved or renamed: apply that edit at the new place, under
     the new name.
   Add no behaviour that neither side had. Generated files (lockfiles, codegen): take either
   side, then rerun the tool that generates them.
   *Done when:* `git diff --name-only --diff-filter=U` is empty and
   `grep -rn '^<<<<<<<\|^>>>>>>>'` finds nothing.
4. **Sweep what merged cleanly.** For every old name, path and signature from step 2, search
   the whole tree with `grep` and `lsp_references`, including files that never conflicted and
   files the other side added (new tests, new callers). Move each use to the surviving API.
   When a constraint says the old name is gone, update callers; do not add an alias or shim.
   *Done when:* every old name has zero live hits, or each remaining hit is justified in notes.
5. **Keep frozen files frozen.** A file that one side's history calls applied, released or a
   record (a migration that already ran, a published schema, a log) keeps that side's content
   byte for byte: `git diff <that side> -- <file>` is empty. The other side's change to it goes
   into a new file after it (the next migration number), and whatever lists those files is
   updated. Keep history as is: no rebase, reset or amend unless the task asks.
   *Done when:* every frozen file is identical to its frozen side.
6. **Prove both intents.** Each test from both sides is still present:
   `git diff --diff-filter=D --name-only HEAD` and the same against `MERGE_HEAD` list no test
   you removed. A test that calls an old name is updated, not deleted. Run the gates; a failing
   test from either side means the integration is wrong, so fix the code, never the test's
   expectation.
   *Done when:* the gates are green, or the failure is reported with its output.
7. **Finish.** `git add` the resolved files and conclude (`git commit`, `git merge --continue`
   or `git rebase --continue`, repeating steps 1–6 for every stopped commit), or call `commit`
   as manager. Resolve instead of `--abort`: aborting discards the work and the same conflict
   comes back. For a large `CONFLICT:` patch, re-delegate that child's assignment on top of the
   current tree instead of hand-applying its diff.
   *Done when:* `git status` shows no operation in progress and nothing uncommitted.

## Output

In the final report (Brazilian Portuguese), per conflict: `file:lines`, the intent kept (both,
or one with the quoted constraint that decided it), the old names swept and the files updated,
each frozen file and the new file that carried the change, and the gate results.
