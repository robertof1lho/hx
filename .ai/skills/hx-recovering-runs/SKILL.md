---
name: hx-recovering-runs
description: Recover from an hx run that halted, failed or changed the wrong files - read the outcome and checkpoints, then choose hx resume, a revert to checkpoint n, a full revert or a new run, instead of resetting the tree by hand. Use when a run ended halted_* or failed_*; when a run's changes must be undone in whole or in part; when an interrupted run must continue.
audience: operator
---
# Recovering hx runs

hx records enough to continue or undo a run precisely: `state.json` holds the phase history,
and a workflow run on the `jail` or `local` backend keeps a shadow snapshot with one checkpoint
per completed phase. Use them instead of `git reset --hard` or `git checkout .`, which also
discard whatever the operator changed. Finding out why the run stopped is `hx-observing-runs`;
this skill acts on the answer.

## Steps

1. **Read the outcome.** `outcome` and `phase` in `.ai/runs/<id>/report.json` (or
   `hx_report`), plus `failureClass` on agentic runs. Done when you can name the outcome, the
   phase it stopped in, and its cause in one line.
2. **Inventory what the run left.** `git status --short`; `git log <baseCommit>..HEAD`
   (`baseCommit` is in the report); `hx checkpoints <id>` for workflow runs (one line per
   phase: `n`, phase, time, paths changed); the `sha` of each `commit_done` event for agentic
   runs; `gh pr list --head <branch>` when the run used `--pr`. Done when you know which files,
   commits, pushes and PRs exist, so no later step duplicates or loses one.
3. **Choose the action.**

   | Outcome | Action |
   |---|---|
   | `halted_user`, `halted_idle`, `halted_budget`, `time_limit`, `halted_resources`, `halted_llm_error`, `failed_exception` | remove the external cause (stuck process, budget, machine load, proxy or model: `hx doctor`), then `hx resume <id>` |
   | `halted_no_progress` (iteration, exploration or repetition limit) | resumable, but the same brief tends to stall again: prefer a new run whose task names `file:line` starting points (`hx-choosing-flows`) |
   | `halted_max_corrections` | not resumable: the correction loop is spent. Read the last failing gate output and review notes, then fix by hand or revert and run again with a sharper task |
   | `halted_needs_authority` | not resumable: the correction needs a protected path or command that this run had no authority for (`needsAuthority` in the report names it). Make that change yourself, or run again with a manager (`--agentic`) that can `authorize` it |
   | `halted_config` | fix `.hx/config.toml` until `hx doctor` is clean (`hx-configuring-projects`), then a new run |
   | `halted_commit_failed`, `halted_delegation_failed` (agentic) | not resumable and no snapshot: keep or `git revert` the manager's commits by sha |
   | completed, but changed the wrong thing | revert (step 5) |

   Done when the action is chosen and its reason written down.
4. **Resume.** `hx resume <id>` starts a new run id at the beginning of the recorded phase,
   with a handoff and the spend carried over. It repeats that phase from scratch without
   de-duplicating effects, so anything step 2 found (a commit, a push, a PR) must be named in
   the handoff or undone first. It refuses a completed run, a non-resumable outcome and a
   different project root; it refuses a moved HEAD unless `--force`, which is right only when
   you moved HEAD yourself and know what the phase will see. Done when the new run has started
   and you hold its id.
5. **Revert.** Only workflow runs on `jail`/`local` have a snapshot, and only a run that ended
   has the final seal the revert needs (a killed process has none).
   - Back to the state after phase `n`: `hx run --revert <id> --to <n> --dry-run`, read the
     list, then run it without `--dry-run`.
   - Undo the whole run: `hx run --revert <id> --dry-run`, then without `--dry-run`.

   The revert touches only paths the run changed. A path modified after the run is preserved,
   listed under "alterados depois do run", and the command exits 1: settle those by hand.
   Done when `git status` shows the intended state and every preserved path has a decision.
6. **Record.** In the report or ai-memory handoff: the outcome, the action, what was undone
   (paths, commits) and the new run id. Done when the next session can continue from it alone.

## Gotchas

- Runs inside a removed worktree are gone unless archived first (`hx-delivering-work`).
- `hx resume` and the revert read `.ai/runs/<id>/` of the checkout you are in: run them from the
  directory where the run happened.
