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
2. **Task in TAREFA format**, criteria inherited from the spec.
3. **Run** in a dedicated git worktree on a feature branch (ADR-0014); `main` only receives merges.
4. **Validate**: gates green, reviewer `APPROVED`, each `Critério` with evidence.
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
| gate fails | read the failing output; correct within the same `Critério`; `diagnostico-de-bugs` if the cause is unclear |
| reviewer `REJECTED` | its notes are the to-do list; answer every note |
| child report thin, or `ok=false` | `run_inspect agent=<profile>`; re-delegate a narrower assignment |
| `CONFLICT:` from a team patch | `skill_open conflitos-de-merge` |
| `BLOCKED:` needs authorization (auto mode) | manager decides with `authorize`, narrowest pattern |
| run stopped (`halted_*`) | the operator resumes with `hx resume <id>` |
