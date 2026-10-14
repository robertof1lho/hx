---
title: Using hx in GitHub Actions
type: concept
status: current
updated: 2026-10-07
confidence: medium
summary: How to run hx in CI through the root composite action (run, review, fix-ci), with a complete example workflow, and how the standalone `hx review` judges a PR or a range of commits.
sources: docs/spec/SPEC-0015-integracao-com-github-revisao-de-pr-imagem-feedback-por-edicao-hooks-checkpoints-retomada-e-cliente-mcp.md, action.yml, src/cli-commands/review.ts
---

# Using hx in GitHub Actions

SPEC-0015 (D5, D6) brings hx to CI in two ways: the `hx review` command, which runs the
`reviewer` profile (a model family different from the executor's) over any diff, and the composite
action `action.yml` at the repository root, which installs the release executable and runs
`hx run`, `hx review` or `hx fix-ci`.

## Standalone `hx review`

```bash
hx review                          # HEAD~1..HEAD (sem esse commit: o diff staged + working tree)
hx review --diff main..HEAD        # qualquer intervalo do git
hx review --pr 7                   # lê o diff por `gh pr diff 7` (título e descrição entram na tarefa)
hx review --pr 7 --comment         # publica por `gh pr review 7 --comment --body-file -`
hx review --pr 7 --verdict-as-review   # --approve / --request-changes conforme o veredito
hx review --diff a..b --task "o que a mudança deve fazer"
```

- The first line of the output is `APPROVED` or `REJECTED`; below it come the reviewer's notes.
- Exit code: `0` APPROVED, `1` REJECTED, `2` wrong usage or diff unavailable/empty.
- A review that does not conclude (budget, iterations, no verdict) **fails closed**: it exits as
  `REJECTED` with the note "revisão sem veredito". In the `implement` workflow the same situation
  does not block the run, because there the deterministic gates have already passed; here no gate
  has run.
- A failure to publish on the PR becomes exit `1`, even with APPROVED.
- The run stays in `.ai/runs/<id>/` with `events.jsonl` and `report.json` (`workflow: "review"`).
- The reviewer receives the injected diff and the instruction that no gate has run; it can still
  read files from the checkout, which in CI should be the PR's head.

## The action

Inputs (`action.yml`):

| Input | Default | What for |
|---|---|---|
| `mode` | `run` | `run` (headless task), `review` or `fix-ci` |
| `task` | empty | the `run` task (TAREFA format); in `review`, what the change should do |
| `pr` | empty | PR number for `review` and `fix-ci` |
| `comment` | `true` | in `review` with `pr`, publishes the verdict as a review comment |
| `version` | `latest` | release tag to install (`v1.2.3`) |
| `proxy-url` | empty | OpenAI-compatible endpoint, written as `[llm].base_url` in the global config |
| `api-key` | required | the endpoint's key, exposed to hx as `HX_PROXY_KEY` |
| `github-token` | `github.token` | `gh` (release download, PR diff and comment) |
| `working-directory` | `.` | project root |

Outputs: `report` (path to the run's `report.json`, empty if there is none) and `exit-code`.

What it does: picks `hx-linux-x64`, `hx-linux-arm64` or `hx-windows-x64.exe` from
`runner.os`/`runner.arch`, downloads it with `gh release download` (works with a private
repository), puts it on the `PATH`, writes a global config in a temporary `HX_HOME` and runs hx
preserving the exit code.

Caveats:

- **Secrets only through `secrets.*`.** The key reaches hx only through the step's `env:`; no script
  interpolates `${{ … }}` (the inputs become environment variables, which also prevents shell
  injection through the task or the PR number).
- **`proxy-url` loses to the project.** The project config wins over the global one; if the
  repository pins `[llm].base_url`, the input has no effect. The endpoint must be reachable from
  the runner (a CLIProxy on your machine's `127.0.0.1` is not).
- **Sandbox.** GitHub runners do not have ai-jail: declare `[operations] backend = "local"` (the
  runner is already disposable) or `"container"` in the project config.
- **Token permissions.** `review` with a comment needs `pull-requests: write`; `run` and
  `fix-ci` that push a commit need `contents: write`.

## Example workflow

`.github/workflows/hx.yml` with a review of every PR and a manually triggered task:

```yaml
name: hx

on:
  pull_request:
    types: [opened, synchronize]
  workflow_dispatch:
    inputs:
      task:
        description: Tarefa para o hx (formato TAREFA)
        required: true

jobs:
  review:
    if: github.event_name == 'pull_request'
    runs-on: ubuntu-latest
    permissions:
      contents: read
      pull-requests: write
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - id: hx
        uses: robertof1lho/hx@v1.2.3
        with:
          mode: review
          pr: ${{ github.event.pull_request.number }}
          version: v1.2.3
          proxy-url: ${{ vars.HX_PROXY_URL }}
          api-key: ${{ secrets.HX_PROXY_KEY }}
      - if: always() && steps.hx.outputs.report != ''
        uses: actions/upload-artifact@v4
        with:
          name: hx-review-report
          path: ${{ steps.hx.outputs.report }}

  run:
    if: github.event_name == 'workflow_dispatch'
    runs-on: ubuntu-latest
    permissions:
      contents: write
    steps:
      - uses: actions/checkout@v4
      - run: |
          git config user.name "hx-bot"
          git config user.email "hx-bot@users.noreply.github.com"
      - id: hx
        uses: robertof1lho/hx@v1.2.3
        with:
          mode: run
          task: ${{ inputs.task }}
          version: v1.2.3
          proxy-url: ${{ vars.HX_PROXY_URL }}
          api-key: ${{ secrets.HX_PROXY_KEY }}
      - if: always() && steps.hx.outputs.report != ''
        uses: actions/upload-artifact@v4
        with:
          name: hx-run-report
          path: ${{ steps.hx.outputs.report }}
```

For `fix-ci`, switch to `mode: fix-ci` and pass `pr:`; the command itself is described in SPEC-0015 (D4).
