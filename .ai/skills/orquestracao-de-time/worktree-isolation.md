# `spawn_team` with `isolation: "worktree"`

- Each child gets its own git worktree created from a snapshot of the current working tree
  (uncommitted and untracked files included), with `node_modules` copied in. Children never see each other's edits.
- After all children finish, each child's diff is applied to the shared repository as a
  patch, in the order of `assignments`. A patch that conflicts is rejected whole; the others
  still apply. The result ends with one line per child: `patch <agent>#<index>: <detail>`,
  where `<detail>` is `applied`, `no changes` or `CONFLICT: <git output>`.
- Worktrees are removed afterwards, on success, error or abort.
- When the run has no local git repository or the operations backend is not local, the call
  returns an error and starts no child; repeat without `isolation` only if the subtasks write
  disjoint files.

## On a rejected patch

1. Read the conflicting child's report to learn what it changed.
2. `delegate` that subtask again (no isolation), with the same task plus: "the files already
   contain the other subtasks' changes; integrate with them; follow `conflitos-de-merge`".
3. `run_validation` before moving on.

**Done when:** every `patch` line reads `applied` or `no changes`, or its subtask was re-delegated and
validated.
