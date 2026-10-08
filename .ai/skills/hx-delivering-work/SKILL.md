---
name: hx-delivering-work
description: Take a finished hx run from green gates to merged - check the report's evidence, open a draft PR (hx pr) or review the diff (hx review), merge --no-ff, archive .ai/runs, then remove the worktree and branch. Use when a run or feature branch is done and must be integrated; when choosing between PR, local merge or discard; when removing a worktree where hx ran.
audience: operator
---
# Delivering hx work

A green run is a claim about one working tree. Delivery turns it into a merge on `main` without
losing the run's trace or taking anything the task did not ask for. Feature work in an hx
project happens in a dedicated git worktree on a feature branch, and `main` only receives
`--no-ff` merges (ADR-0014). The exceptions (a single doc or config edit, a one-line hotfix, an
operator who said "work in place") are the operator's call.

## Before the run

Check whether you are already isolated: `git rev-parse --git-dir` differs from
`git rev-parse --git-common-dir` inside a linked worktree. If not, create one from an updated
`main`: `git worktree add <path> -b <branch> main`, run the check command there once (a red
baseline makes every later failure ambiguous), and start hx from that directory, so its runs
land in `<path>/.ai/runs/`. Done when `git worktree list` shows the path on the branch.

## Steps

1. **Check the claim.** In `.ai/runs/<id>/report.json`: `outcome` is `completed` or
   `completed_unreviewed`, no gate reads `FALHOU`, and every task criterion has evidence (a
   command you saw pass, a `file:line`; agentic runs list it in `finalMessage`).
   `git status --short` shows only files the task's `Scope` allows. Workflow runs leave their
   changes uncommitted (only the agentic `manager` commits, with its `commit` tool): commit them
   yourself, staging by path, never `git add -A`, which sweeps scratch files in. Done when every
   criterion has evidence and the branch holds only intended commits.
2. **Choose the route** and write down why.

   | Route | When | How |
   |---|---|---|
   | draft PR | the work goes through a remote | `hx pr <runId> [--base b] [--issue n [--close]]`; it re-runs the gates first. `hx run --pr` does the same at the end of a run |
   | local merge | the operator integrates locally | `hx review --diff main..<branch>` first: without `--diff` it reviews only `HEAD~1..HEAD` |
   | discard | the approach failed or the need vanished | record the reason (spec, handoff), then step 5 with `git branch -D` |

   `hx pr` refuses before touching the remote when the outcome is not delivered, a gate failed,
   HEAD is `main`/`master` or detached, or no commit is ahead of the base. Each refusal names
   its cause: fix that cause, do not bypass it with a manual `gh pr create`. Done when the route
   and its reason are written in your report.
3. **Run the full check on the branch tip.** `bun run check` in the hx repository (`hx check`
   runs a project's gates). GitHub CI can be unavailable: when `gh run view <id>` says the job
   was not started (billing or spending limit), the full local check is the operator-approved
   substitute. Say "local check green, CI did not run" in the report, never "CI green".
   Done when the check exits 0 on the commit you will merge.
4. **Merge.** From the main checkout: `git merge --no-ff <branch>`, then run the check again
   on the merge result when `main` moved since the branch started. A conflict goes to
   `conflitos-de-merge`. Done when the merge commit exists and the check is green on it.
5. **Archive the traces, then clean up.** `.ai/runs/` is gitignored and lives in each
   checkout, so `git worktree remove` deletes the worktree's runs, snapshots included; the
   central index (`$HX_HOME/runs/index.jsonl`) keeps pointing at the missing path.
   - `cp -r <worktree>/.ai/runs/. <main>/.ai/runs/`
   - `git worktree remove <worktree>`; when it refuses, read `git -C <worktree> status --short`
     and use `--force` only when what remains is known to be disposable (`node_modules`).
   - `git branch -d <branch>` (lowercase `-d` refuses an unmerged branch).

   Done when the run ids are listed in `<main>/.ai/runs/` and `git worktree list` no longer
   shows the path.
6. **Close the wiki.** When the change created or altered knowledge: update the page (in the hx
   repository, `docs/concepts/estado-atual-do-hx.md` for a new capability), then
   `hx wiki index` and `hx wiki lint`. Done when lint reports no error.

## Report

Route and reason; merge commit or PR URL; check command and result, and whether CI ran; run ids
archived; worktree and branch removed, or why they were kept.

## Elsewhere

Choosing the flow and writing the brief: `hx-choosing-flows`. Finding out what a run did:
`hx-observing-runs`. Undoing a run: `hx-recovering-runs`. GitHub commands in detail:
`docs/concepts/entregar-pelo-github-com-o-hx.md`.
