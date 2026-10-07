# Development flows under hx

## Choose the flow

| Task shape | Flow | Command (operator or outer orchestrator) |
|---|---|---|
| One well-specified change, mostly sequential | `implement` workflow: IMPLEMENT → VALIDATE (gates) → REVIEW → CORRECT loop | `hx run "<task>"` (`--spec SPEC-NNNN` when it closes a spec, `--ui` for interface work) |
| Several independent pieces, or research + code | agentic: `manager` decomposes and delegates | `hx run --agentic "<task>"` |
| A direction that is not yet a spec | `spec` workflow: the curator drafts a spec page, gates, review | `hx run --workflow spec "<request>"` |
| Interactive steering | TUI | `hx` |
| From another agent (Claude Code, Codex) | MCP control plane, detached run | `hx_start` → `hx_status`/`hx_wait` → `hx_report` |

The gates (`[[validation.gates]]` in the config) always run before delivery: in `implement`
after every IMPLEMENT/CORRECT, in agentic inside `commit`, which refuses while a gate fails.

## The standard development loop

1. **Spec first for anything non-trivial.** A spec under `docs/spec/` with criteria in
   `| # | Critério | Como se verifica |`; ADRs for hard-to-reverse choices.
2. **Task in TAREFA format** (English headings), the spec's criteria rows copied under
   `| # | Criterion | How to verify |`.
3. **Run** in a dedicated git worktree on a feature branch (ADR-0014); `main` only receives merges.
4. **Validate**: gates green, reviewer `APPROVED`, each criterion with evidence.
5. **Close**: wiki updated (`hx wiki index`, `hx wiki lint`), merge `--no-ff`.

## Delegating inside a run (manager, main)

| Need | Tool | Profile |
|---|---|---|
| one assignment whose result decides the next step | `delegate` | `implementer`, `researcher`, `reader` |
| independent assignments in parallel | `spawn_team` (`isolation: "worktree"` for parallel writers) | any |
| validation without delivery | `run_validation` | — |
| delivery | `commit` (runs the gates first) | manager only |

A child never sees your history: write every assignment in the TAREFA shape, with the paths it
must read first. Use `reader` for anything a cheap model can answer (listings, "does X exist",
running the suite) and keep `researcher` for questions that need synthesis or the web. After a
child returns, check its claims with `run_inspect` and a spot `read_file` before building on them.

## When things go wrong

| Signal | Do |
|---|---|
| gate fails | read the failing output; correct within the same criterion; `diagnostico-de-bugs` if the cause is unclear |
| reviewer `REJECTED` | its notes are the to-do list; answer every note |
| child report thin, or `ok=false` | `run_inspect agent=<profile>`; re-delegate a narrower assignment |
| `CONFLICT:` from a team patch | `skill_open conflitos-de-merge` |
| `BLOCKED:` needs authorization (auto mode) | manager decides with `authorize`, narrowest pattern |
| run stopped (`halted_*`) | the operator resumes with `hx resume <id>` |

## Feature lifecycle (SPEC-0016)

Domain → spec → plan → implement → verify → document → archive. Domain, model and plan are
optional sections of the spec (`skill_open modelo-de-dominio`, `skill_open planejamento`); the
lint rule `dominio-coerente` checks them only when present. Closing a spec (`hx run --spec
SPEC-NNNN`) requires every criteria row to carry `Estado` and `Evidência` that resolve to real
paths; after an approved review the run generates `docs/features/SPEC-NNNN-*.md` from the run
artifacts (DOCUMENT), marks the spec `implementada`, and appends to `CHANGELOG.md` (ARCHIVE).
`hx wiki feature SPEC-NNNN [--check]` renders or checks that page.

## Delivery and extensions (SPEC-0015)

| Need | Command or config |
|---|---|
| open a draft PR after green gates | `hx run … --pr`, or `hx pr <runId>` for a finished run |
| start from a GitHub issue | `hx run --issue <n> [--close]` |
| fix a red CI on a branch or PR | `hx fix-ci --pr <n>` (`--max-attempts`, default 2) |
| independent review of any diff or PR | `hx review --diff <a>..<b>` or `--pr <n> [--comment]` |
| run hx in GitHub Actions | `action.yml` at the repo root (input `mode`: run, review or fix-ci) |
| attach screenshots to a task | `hx run --image <file>` (repeatable); `images` in `hx_start` |
| fast feedback after every edit | `[validation] on_edit = ["<cmd>"]` |
| react to run events from shell or HTTP | `[[hooks]] event = "run_end" command = "…"` or `url = "…"` |
| go back to an earlier phase | `hx checkpoints <runId>`, then `hx run --revert <runId> --to <n>` |
| use a third-party MCP server's tools | `[[mcp.servers]] name, command/args or url`; list `mcp__<server>__*` in the profile's `tools` |

All GitHub operations go through the authenticated `gh` CLI; a resumed run tells the agent
which tool call was interrupted, so verify that call's effect before repeating it.
