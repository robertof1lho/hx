---
name: conflitos-de-merge
description: Resolve a git merge, rebase or patch conflict by preserving the intent of both sides, then prove the result with the gates. Use when `spawn_team` returns `CONFLICT:` for a child's worktree patch; when a merge or rebase stops on conflicting hunks.
---
# Merge conflicts: keep both intents

**Where you are.** Most often the `manager` after `spawn_team` with `isolation: "worktree"`:
a child line says `CONFLICT:` because its patch no longer applies on the shared tree. Also any
agent whose `git merge`/`git rebase` stopped on conflicts.

**Tools.** `run_command` with `git status`, `git diff`, `git log` (when allowed); `read_file`
and `edit_file` for the hunks; `run_validation` (manager) or the gates in `<run_context>`;
`run_inspect` to read what each child actually changed; `delegate` to `implementer` when the
resolution needs new code.

## Procedure

1. **See the state.** List the conflicting files and, for a `CONFLICT:` line, which child and
   which assignment produced the patch.
   *Done when:* you know every conflicting file and the two changes that collide in each.
2. **Recover each side's intent.** Read the assignment (or commit message) behind each side
   and the `Critério` it serves.
   *Done when:* for every hunk you can state in one line what each side wanted.
3. **Resolve each hunk.** Keep both intents when they are compatible. When they are not,
   keep the one the current task's `Critérios` require and record the trade-off with
   `note_append`. Add no behaviour that neither side had. For a child patch that did not
   apply, re-delegate the slice on top of the current tree instead of hand-merging large
   diffs.
   *Done when:* no conflict markers remain (`grep -n '^<<<<<<<\|^>>>>>>>'` is empty).
4. **Prove it.** Run the gates (typecheck, tests, lint).
   *Done when:* they are green, or the failure is reported with its output.
5. **Finish.** Stage and continue the merge or rebase, or move on to `commit` (manager).
   *Done when:* git reports no operation in progress.

## Output

In the final report (Brazilian Portuguese): each conflict, the decision taken, the trade-off
when one intent was dropped, and the gate results.
