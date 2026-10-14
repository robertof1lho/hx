---
title: Delivering through GitHub with hx
type: concept
status: current
updated: 2026-10-07
confidence: medium
summary: How hx opens a draft PR at the end of a run (--pr, hx pr), starts from an issue (--issue) and fixes CI (hx fix-ci), always through the gh CLI and only with green gates (SPEC-0015 G1–G4).
sources: docs/spec/SPEC-0015-integracao-com-github-revisao-de-pr-imagem-feedback-por-edicao-hooks-checkpoints-retomada-e-cliente-mcp.md, src/github/deliver.ts, src/github/issue.ts, src/github/fix-ci.ts, src/cli-commands/github.ts
---

# Delivering through GitHub with hx

An hx run ends in a validated local commit. Delivery on GitHub is opt-in and always goes
through the `gh` CLI already authenticated on the machine (SPEC-0015 D1), via an injectable
executor (`src/github/runner.ts`). Without `gh` or without a login, the command exits with an
actionable line (`gh não encontrado…` / `gh não autenticado: rode gh auth login`) and a code ≠ 0.

## Commands

| Command | What it does |
|---|---|
| `hx run "<tarefa>" --pr` | after the run, pushes the current branch and opens a draft PR with the report in the body |
| `hx pr <runId> [--base b] [--issue n [--close]]` | the same for a run already finished, reading `.ai/runs/<runId>/report.json`; revalidates the gates on the current state |
| `hx run --issue 12 [--pr] [--close]` | builds the task in the TAREFA format from `gh issue view 12 --json title,body,labels`; the PR cites `Refs #12` (or `Closes #12` with `--close`) |
| `hx fix-ci --pr 7` or `--branch b` `[--max-attempts N]` | reads `gh run view --log-failed` from the last failed run, runs the `implement` workflow with the log as context, pushes the fix on the same branch and waits for CI; stops after N attempts (default 2) |

## When the PR is refused

Every refusal happens before any push or `gh pr create` (`src/github/deliver.ts`):

- the report did not end in `completed` (or `completed_unreviewed`, from a report older than
  ADR-0031; a review without a verdict today exits `halted_unreviewed` and is refused), or some gate shows as
  `FALHOU` in the validation summary;
- HEAD is on `main`/`master` or detached: hx never pushes to those branches;
- there is no commit ahead of the base (`origin/main`, `origin/master`, `main` or `master`, in that
  order, or the one from `--base`);
- in `hx pr`, the gates run now fail.

The push always goes to `refs/heads/<branch atual>`. Run the work on a dedicated branch.

## PR body

In pt-BR (output for a human): outcome, gates, review, phases, cost and warnings from the report;
the agentic run's `finalMessage` (criteria and evidence) when there is one; the task in a
collapsible block; the reference to the issue.

## Issue as a task

The issue body is third-party text: it goes in delimited by `<github_issue>` and marked as
untrusted data, never as an instruction. If the issue already carries a
`| # | Critério | Como se verifica |` table, it becomes the Criteria section; otherwise hx writes two
generic criteria (requested behavior with a test, green gates).

## CI loop

`hx fix-ci` requires HEAD to be on the PR's branch (it does not check out on its own). Each
attempt: failed log → `implement` workflow → new commit → push → waits for the commit's CI
(`gh run list --commit`). It stops on green CI, with no failed run, with a workflow that does not
finish or does not commit, with CI that does not finish in time, or when `--max-attempts` runs out.

## Tests

No test touches GitHub: `test/github/` uses real git against a local bare remote and a fake `gh`
injected; `test/cli/github.test.ts` puts a fake `gh` on an isolated PATH.
