# SPEC-0015 — GitHub integration, PR review, image, per-edit feedback, hooks, checkpoints, resumption and MCP client

- **Status:** implemented (2026-10-06, branch `worktree-perfis-padrao-skill-hx`): fronts F1–F6 merged (`bf1cf0c` F1, `70a32ba` F2, `9e4b28b` F3, F4, `c67d565` F5, `08c4f15` F6); no test touches the real GitHub; validation with the real `gh` and a real model not done yet
- **Date:** 2026-10-06
- **Depends on:** ADR-0003, ADR-0008, ADR-0013, ADR-0016, ADR-0024, ADR-0025, SPEC-0013 (Q25 snapshot and revert), SPEC-0014
- **Sources:** comparison with 15 reference harnesses on 2026-10-06 (summarized in RESEARCH-0004 and in the session report); operator's decision on 2026-10-06: implement the 11 items at once, in parallel

## 1. Problem

hx delivers a validated local commit and stops there. The reference harnesses (Claude Code,
Codex, Jules, Copilot coding agent, Cursor, OpenHands, Aider) close the cycle on GitHub (PR,
CI fixes, review, issue as input) and offer extensions that hx does not have:
- **GitHub:** there is no GitHub code in `src/`. The run ends in a local commit, with no PR. There is no
  GitHub Action, no CI fix loop, and no input from an issue.
- **Review:** the reviewer from another model family (ADR-0013) only runs inside an
  `implement` run, never over an arbitrary diff or PR.
- **Image:** there is no image input (no `image_url` in `src/`); a UI task with a
  screenshot does not reach the model.
- **Per-edit feedback:** the gates run per phase, not after each edit; the
  diagnostics hook only knows biome (`src/hooks/diagnostics.ts`).
- **Hooks:** six events and only TS modules (`src/hooks/registry.ts`); no shell or HTTP hook,
  no session, compaction or subagent event.
- **Checkpoints:** the revert covers the whole run (`src/kernel/snapshot.ts`, Q25).
- **Resumption:** `hx resume` restarts the phase without telling the model which call was interrupted.
- **MCP:** hx is an MCP server (ADR-0025) and a client only of ai-memory; it does not consume tools
  from third-party MCP servers.

## 2. Decisions

- **D1 — GitHub through `gh`.** Every GitHub operation goes through the `gh` CLI (already authenticated on the
  machine), via an injectable module (`src/github/`), with no new dependency. Tests use a fake
  `gh`; no test creates a real PR, issue or comment.
- **D2 — PR is opt-in and only after the gates.** `hx run … --pr` (and `hx pr <runId>`) pushes the
  run's branch and opens a draft PR with the report (criteria and evidence) in the body. Without green
  gates there is no PR. It never pushes to `main`/`master`.
  Usage guide: [Delivering through GitHub with hx](../concepts/entregar-pelo-github-com-o-hx.md).
- **D3 — Issue as task.** `hx run --issue <n>` reads the issue's title, body and labels and builds
  the task in the TAREFA format; the resulting PR references the issue (`Closes #n` only with `--close`).
- **D4 — CI loop.** `hx fix-ci [--pr <n> | --branch <b>]` reads the log of the last failed run
  (`gh run view --log-failed`), runs the `implement` workflow with that log as context and pushes
  the fix on the same branch; it stops after N attempts (default 2).
- **D5 — Standalone review.** `hx review [--pr <n> | --diff <base>..<head>]` runs the
  `reviewer` profile over the diff and prints the verdict; with `--comment`, it posts it as a review
  comment on the PR.
- **D6 — GitHub Action.** `action.yml` at the root (composite) installs the release executable and
  runs `hx run --headless` (or `review`/`fix-ci`) with declared inputs; secrets only through
  `secrets.*`. Full example in [Using hx in GitHub Actions](../concepts/usar-o-hx-no-github-actions.md).
- **D7 — Image.** `hx run --image <arquivo>` (repeatable) and `images` in `hx_start` attach PNG,
  JPEG, WebP or GIF as `image_url` parts (base64 data URL) in the first message, in the
  OpenAI dialect; size cap per image; the recorded payload stores hash and size, not the image.
- **D8 — Per-edit feedback.** `[validation] on_edit = ["<cmd>", …]` runs fast commands
  after each successful `write_file`/`edit_file` and appends the (truncated) output to the tool's
  result; empty by default; `hx init` suggests the stack's typecheck.
- **D9 — Declarative hooks.** `[[hooks]] event = "<evento>"` with `command = "…"` (shell, event JSON
  on stdin) or `url = "…"` (JSON POST), plus `timeout_s`. New events:
  `session_start`, `session_end`, `pre_compact`, `post_compact`, `subagent_start`,
  `subagent_stop`, `run_end`. A shell hook runs through the run's operations (jail when there is one);
  a hook failure becomes an event and never brings down the run.
- **D10 — Per-phase checkpoints.** The shadow snapshot (Q25) gains a ref per completed phase
  (`refs/hx/cp/<n>-<fase>`); `hx checkpoints <runId>` lists them; `hx run --revert <runId> --to <n>`
  goes back to one with the same protections as the current revert.
- **D11 — Resumption that warns.** On resume, the first message includes a `<handoff>` block with
  the last tool call that received no result (name, summarized arguments) and the
  instruction to verify its effect before repeating it.
- **D12 — Generic MCP client.** `[[mcp.servers]] name, command, args, env` (stdio) or `url`
  (HTTP); the tools become `mcp__<servidor>__<ferramenta>` and only reach profiles that
  list them in `tools` (or `mcp__<servidor>__*`). The server runs outside the jail, like ai-memory;
  every result comes marked as untrusted (`<untrusted_tool_output>`).

## 3. Acceptance criteria

| # | Criterion | How to verify |
|---|---|---|
| G1 | `hx run --pr` with green gates pushes the run's branch and opens a draft PR with the report; with a red gate, without a dedicated worktree/branch or on `main`, it refuses without touching the remote | tests in `test/github/` with fake `gh` and git |
| G2 | `hx pr <runId>` opens the PR of an already completed run | test with fake `gh` |
| G3 | `hx run --issue 12` builds the TAREFA task from the issue and the PR cites `#12` | test with fake `gh` |
| G4 | `hx fix-ci --pr 7` reads the failed log, runs the fix and pushes; stops after N attempts | test with fake `gh` and fake LLM |
| G5 | `hx review --diff a..b` prints `APPROVED`/`REJECTED` from the `reviewer` profile; `--pr 7 --comment` posts the comment through `gh` | tests with fake LLM and `gh` |
| G6 | Valid `action.yml`, with inputs `task`, `mode` (run/review/fix-ci), `version`; an example workflow in `docs/` | test that parses the YAML; inspection |
| I1 | `hx run --image tela.png` sends an `image_url` part (data URL) in the first message; an invalid format or size refuses before calling the model; the recorded payload stores hash and size | test in `test/kernel/` with a fake server capturing the body |
| I2 | `hx_start` accepts `images` (paths) | test in `test/mcp/` |
| E1 | With `[validation] on_edit`, each successful `write_file`/`edit_file` appends the command's output to the result; a failing command does not bring down the tool | test in `test/tools/` |
| H1 | A shell `[[hooks]]` receives the event JSON on stdin; a `url` one receives a POST; failure and timeout become a `hook_failed` event | tests in `test/hooks/` with a local HTTP server |
| H2 | The new events (`session_start/end`, `pre/post_compact`, `subagent_start/stop`, `run_end`) fire hooks | tests in `test/hooks/` |
| C1 | Each completed phase records a checkpoint; `hx checkpoints <runId>` lists them; `--revert <runId> --to <n>` reverts only what changed after it | tests in `test/kernel/snapshot*.test.ts` |
| R1 | `hx resume` of a run interrupted in the middle of a tool injects the warning with the call that has no result | test in `test/orchestrator/` |
| M1 | A declared stdio MCP server exposes its tools as `mcp__srv__x` only to profiles that list them; a call returns the result marked as untrusted; a server that does not start becomes a warning, does not break the run | tests in `test/mcp/` with a fake MCP server in a child process |
| T1 | `bun run check` green; the `hx` skill and `hx doctor` show the new commands and keys | `bun run check`; inspection |

## 4. Out of scope

- Creating real PRs, issues or comments in the tests or in the validation of this spec.
- Integration with Linear/Jira (trigger: an operator asking for it).
- Checkpoint per model turn (only per phase); trigger: per-phase revert proving insufficient in a real case.
- Browser / computer use.

## 5. Risks and open questions

**Parallel execution (operator's decision, 2026-10-06).** Six fronts, each in a worktree
from the same commit, with an owner per file; the controller merges and runs `bun run check` after
each merge. **F1** G1–G4 (`src/github/`, commands `pr`, `--issue`, `fix-ci`); **F2** G5, G6
(`hx review`, `action.yml`); **F3** I1, I2 (image); **F4** E1, H1, H2 (per-edit feedback and
hooks); **F5** C1, R1 (checkpoints and resumption); **F6** M1 (MCP client).

- `gh` missing or not authenticated: the GitHub commands fail with the hint, never silently.
- Shell hooks and MCP servers execute project code: the permissions policy and the
  run's jail apply (hooks), and the same regime as ai-memory (MCP, outside the jail, declared in the
  versioned config).
