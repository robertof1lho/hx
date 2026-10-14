# ADR-0014: Features and subagents run in a dedicated git worktree

- **Status:** accepted
- **Date:** 2026-09-06

## Context
Development of `hx` already uses the `superpowers` flow (SDD — one implementer
subagent per task, review between tasks, whole-branch review at the
end). That flow assumes an isolated workspace: `sdd-workspace` writes a
ledger and artifacts to `.superpowers/sdd/<plano>/`, and the tasks commit in
sequence on a feature branch. Running it directly on `main` mixes work in
progress with the stable branch, leaves `main` dirty while a phase is not closed, and
turns any discard ("this phase did not pan out") into a risky `git reset` instead
of a `git worktree remove`.

Until now this was a habit, not a written rule — no ADR, README or CLAUDE.md
mentioned worktrees. New Claude Code sessions start without this context.

## Decision
Every new feature, phase port (SPEC-000x) and SDD execution happens
in a **dedicated git worktree**, created from an up-to-date `main`, on a named feature
branch (`ts-fase-N`, `wip/<assunto>`, etc.). `main` only receives
merges — never direct commits of work in progress.

- The worktree is created with the `superpowers:using-git-worktrees` skill (or
  `git worktree add`) at the start of the work, before the first task.
- Implementer subagents inherit the controller's worktree; they do not create their
  own. The isolation is of branch/working tree, not of process.
- It is closed with `superpowers:finishing-a-development-branch`: `--no-ff` merge into
  `main`, then `git worktree remove` + `git branch -d`.
- **Exceptions, without a worktree:** editing a single doc/config file, a one-line
  hotfix, or when the operator explicitly declares "work in place"
  in this session. The exception belongs to the operator, not the agent — when in doubt, create the
  worktree.

## Alternatives considered
| Option | Isolation | Context switch | Discard | Cost |
|---|---|---|---|---|
| Commits directly on `main` | none | zero | risky `git reset` | `main` dirty between phases |
| Feature branch in the same working tree | of branch | `git checkout` (touches the files) | `git branch -D` | stash/checkout on every back-and-forth |
| **Dedicated worktree** | of branch **and** of working tree | `cd` to another folder | `git worktree remove` | one more directory on disk |

## Consequences
**Easy:** `main` stays always clean and testable; comparing the phase in progress with
`main` means opening two folders; abandoning a line of work means removing a
directory; the SDD flow runs as it was designed.

**Hard:** one more setup step at the start of each task; the operator needs to
know which folder they are in. Mitigated by the skill doing the work and by this rule
being in `CLAUDE.md` (read every session).

**Reversal:** going back to "branch in the same working tree" just means stopping running
`git worktree add` — nothing in the code depends on this.
