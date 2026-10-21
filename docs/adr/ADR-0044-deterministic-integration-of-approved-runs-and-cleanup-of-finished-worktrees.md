# ADR-0044: Deterministic integration of approved runs and cleanup of finished worktrees

- **Status:** accepted
- **Date:** 2026-10-14
- **Related:** ADR-0014, ADR-0024, ADR-0030, ADR-0031, ADR-0034, ADR-0043

## Context
The Charter makes integration automatic (C16) under three rules: nothing reaches `main` without
green gates and approval from the judges (C11), orchestration that a script does without error
is code (C8), and agents never push to `main` (C13). Work reaches `main` through a `--no-ff`
merge from a dedicated worktree (C14, ADR-0014).

How `hx run` used git before this decision:

- It works **in place**, in the checkout given by `--root` (default: the current directory), on
  whatever branch is checked out. It creates no branch and no worktree for the run. The only
  worktrees hx creates are detached `wt-*` scratch worktrees under `.git/hx-worktrees/`, for
  `spawn_team` children and best-of-N judging, cleaned by `sweepOrphanWorktrees` at run start.
- The `implement` workflow **does not commit**: it leaves the change in the working tree. The
  `--agentic` manager commits through the `commit` tool, which runs the gates first and refuses
  on red. Only the "hx init" commit (ADR-0038) is made by the harness itself.
- `--pr` (SPEC-0015) uses the branch that is checked out, refuses `main`/`master` and detached
  HEAD, and pushes that branch.

So the operator's habit from ADR-0014 (a worktree per feature, then a merge) was the only
isolation, and closing it was manual: merge, push, `git worktree remove`, `git branch -d`.
Finished worktrees piled up.

## Decision
hx itself, in deterministic code (`src/orchestrator/integrate.ts`), integrates a run when
`[integrate] enabled = true` or `hx run --integrate` is given. It is off by default (C5): without
the key or the flag nothing changes. The permission floor for agents is unchanged; the push is
done by the harness, after the checks below, never by a model.

**Conditions** (all checked in code, any one missing means no integration):
- the run ended `completed`, and no gate in the report failed; at least one gate is configured;
- the review is on and **approved**: in a workflow, `review.status = approved` (inconclusive,
  `no_verdict`, `skipped` and `disabled` do not approve, ADR-0031); in `--agentic`, the
  completion judge's last verdict was `COMPLETE` (ADR-0034). A judge that ran with the
  implementer's family and had no panel of another family does not approve either (ADR-0030,
  ADR-0043). `[integrate] require_review = false` is a config error;
- the backend is `local` or `jail` (the work is on the host);
- the run worked on a branch (not detached, not the target) and the working tree was clean, apart
  from the run traces (.ai/runs), when the run started. That is what lets hx tell the run's changes apart.

**Steps:** commit what the run left pending with the `commit` tool (gates first) → fetch the
target from the remote → `git merge --no-ff` in a detached `wt-*` worktree at the fetched target,
with the repository's hooks off (the operator's checkout is never touched) → the full gates on
the merged tree → `git push <remote> <merge>:refs/heads/<target>`, without force (a remote that
moved since the fetch rejects the push) → cleanup. Events: `integrate_start`, `integrate_merged`,
`integrate_gates`, `integrate_pushed`, `integrate_conflict`, `integrate_failed`,
`integrate_cleanup`; the result goes to `report.json` under `integration`. Any failure before the
push leaves the remote untouched; the CLI exits non-zero with the reason.

**Conflicts:** the merge is aborted, the scratch worktree removed, and the run reports
`integration_conflict` with the conflicting files. A model does not resolve conflicts in this
iteration; resolution by an agent is a recorded trigger in [Gaps and
triggers](../concepts/lacunas-e-gatilhos.md).

**Cleanup** (`[integrate] cleanup`, default on), after a successful push:
- the run's remote branch (e.g. from `--pr`) is deleted only when its tip is contained in the
  pushed merge;
- the run's worktree is removed with a plain `git worktree remove` (never `--force`), after its
  run folders (.ai/runs) are copied to the main checkout; its local branch is deleted only if it still
  points at the merged tip. A run in the main checkout keeps it;
- a sweep over the other worktrees of the repository, the same as `hx worktrees clean`.

**Sweep** (`hx worktrees clean [--dry-run]`, `src/operations/worktree-clean.ts`): a worktree
leaves when its branch was merged into the target (its tip is reachable from the target and is
not on the target's first-parent line, so a fresh branch with nothing of its own stays), it has
no uncommitted or untracked change, it is not locked, it is not the main checkout, and no live
hx run uses it (`.ai/runs/*/process.json` with a live pid). Its local branch is deleted. Every
other worktree is listed with the reason. Detached worktrees are left to the `wt-*` orphan
sweep. `--dry-run` only lists. The command reads local refs only (`<remote>/<target>`, else the
local target); it does not fetch.

## Alternatives considered
| Alternative | Why not |
|---|---|
| An agent merges and pushes (with authority) | Breaks C8 and C13: a merge that a script does without error must not depend on a model, and agents never push to `main` |
| hx creates a branch and worktree per run | A larger change to how every run works; the operator already works in a worktree per feature (ADR-0014), so the checkout's branch is the run's branch |
| Merge in the operator's checkout of `main` | Touches the operator's files and fails when `main` is dirty or checked out elsewhere; a detached scratch worktree is isolated and cleaned by the existing orphan sweep |
| Accept a dirty tree at the start and commit everything | Mixes the operator's uncommitted work into the run's commit |
| Resolve conflicts with an agent now | More moving parts before there is data on how often conflicts happen (C6); recorded as a trigger |
| `git branch -D` / `git worktree remove --force` | Could drop work; the sweep only removes what git removes without force, and branch deletion checks the tip it verified |

## Consequences
- An approved, green run lands on the remote target without a human step, and finished worktrees
  stop piling up.
- The local target branch is not updated (it may be checked out somewhere); the operator pulls.
- Integration needs the run to start from a clean branch other than the target; otherwise it
  refuses with `dirty_before_run`, `on_target` or `detached_head`.
- The merged tree is checked with the `node_modules` copied from the run's worktree and the
  `[setup]` commands, if any; a stack whose dependencies live elsewhere may need `[setup]`.
- Revisit when `integration_conflict` is frequent (agent resolution), or when hx starts creating
  its own branch per run.

## Amendment (2026-10-21): delivery by PR, same-family review, the PR writer
The owner subscribes only to Claude, so every run is judged by the implementer's family; with the
rule above `[integrate]` never integrated. Some projects also want a PR instead of a push. Three
changes, all in code (`src/orchestrator/integrate.ts`, `src/github/deliver.ts`,
`src/github/pr-text.ts`, `src/orchestrator/pr-writer.ts`):

1. **`[integrate] delivery = "push" | "pr"`** (default `"push"`, the behaviour above) and
   **`draft = true | false`** (default `false`, read only by `pr`). `pr`: after the same conditions
   and the commit of pending work, hx fetches the target, pushes the run's branch to `<remote>`
   (never the target, never `main`/`master`, no force) and opens a PR into `target` with `gh`
   (`openDraftPr`, now with an optional draft flag). The result is `status: "pr_opened"` with
   `pr.url`, the event `integrate_pr_opened`; a `gh` failure is `integrate_failed` with
   `pr_failed`. No cleanup runs: the run's worktree and branch stay until the PR is merged, and the
   sweep (`hx worktrees clean`) removes them afterwards. `hx run --pr` keeps opening a draft PR;
   when `[integrate]` is on with `delivery = "pr"`, the flag adds nothing (one PR, opened by the
   integration).
2. **Same-family review counts under `[models] family_guard = "model"`.** That setting is the
   owner's explicit acceptance of same-family judging (ADR-0030, amendment 2026-10-14). An approved
   review (or a `COMPLETE` from the completion judge) with `familyDegraded` and no panel then
   integrates, and `report.integration.warnings` and the `integrate_start` event carry
   `same_family_review_accepted`. Under `prefer` or `strict` the refusal `review_degraded` stays. A
   `COMPLETE` reached only through unverifiable criteria still does not integrate.
3. **The PR writer.** A new profile, `.ai/agents/pr-writer.md` (light model, read-only `read_file`
   and `grep`, no shell; `output_schema` `{title, body}`; eager skill `escrita-de-pr`), writes the
   delivery text. hx code gathers the facts (task, report summary with criteria and evidence,
   `git diff --stat base...run`, the run's commits, recent subjects of the target) and calls it in
   both modes: in `pr` for the PR title and body, in `push` for the body under the merge subject
   `Merge branch '<branch>' (hx run <id>)`. The title is cut to 72 characters and an issue line
   (`Closes #n`/`Refs #n`) is enforced by code. Any writer failure (no profile, model unavailable,
   invalid JSON) falls back to the report-based PR body, or to the bare merge subject, and is
   recorded as `text: "fallback"` with `writerError`; delivery never waits on it. The manager loads
   `escrita-de-pr` eagerly too, so its `commit` titles follow the same rule.

The permission floor is unchanged: agents still cannot push to `main`/`master`; every push in both
modes is done by hx code after the checks.

