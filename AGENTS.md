# Project instructions

> Read by every agent that works here: hx runs inject it, Claude Code imports it from
> `CLAUDE.md`, Codex and other tools read it directly. Keep it under ~100 lines; procedures go
> into skills (`.ai/skills/`), knowledge into the wiki (`docs/`).

## What this repository is
`hx`: a hand-built agentic coding harness in TypeScript on Bun (rewrite complete, ADR-0015). The
harness orchestrates agents; its own code is written by humans and reviewed with extra care,
because a bug here multiplies across every run. The profiles in `.ai/agents/`, the skills in
`.ai/skills/` and the prompt strings in `src/` are prompts too, and follow `.ai/PROMPTING.md`.

## Start here
1. `hx wiki orient`, then `docs/index.md` (catalog with one line per page). The entry page is
   `docs/concepts/visao-geral-e-por-onde-comecar.md`; the current state is
   `docs/concepts/estado-atual-do-hx.md`.
2. Read the ADRs and specs for the area you touch before changing it.

## Where things are
| Path | Holds |
|---|---|
| `src/` | the harness: `config/` (`index.ts` loads `Config`; `toml.ts`, `sections.ts`, `models.ts`; `builtin-floor.ts`, the embedded default agents and skills), `kernel/` (loop, LLM, budget, events), `orchestrator/` (`machine.ts` is the `Orchestrator` entry point; project context, tool wiring, workflow ctx, review, interactive session, report/state, snapshot and legacy path each in its own file), `tools/`, `operations/` (jail, local, ssh, container), `workflows/`, `wiki/`, `mcp/`, `tui/`, `workers/`, `permissions/`, `eval/`, `shim/` (the Anthropic/OpenAI front door to the model providers, ADR-0046) |
| `test/` | mirrors `src/`; `bun test` |
| `.hx/` | this repo's hx config, as in every project created by `hx init`: `config.toml` (models, gates, backend, budget), `workers.toml` (worker policy) |
| `.ai/` | agents, skills, hooks, `CONTEXT.md` (glossary), `PROMPTING.md`, `runs/` (traces, not versioned) |
| `docs/` | the LLM wiki: `adr/`, `spec/`, `concepts/`, `research/`, `debts/`, `raw/`, `templates/` |
| `observatorio/` | the observatório (ADR-0039): Bun API (`src/server.ts`) over runs, VMs and CLIProxy plus the Go TUI in `tui/`; own `AGENTS.md`, tests and `package.json`. `hx observatorio` opens it; `bun run check` runs its `bun test` and typecheck, `go test` stays out (`bun run tui:test` there) |
| `evals/` | eval suites with hidden oracles; `baselines/` (versioned `hx eval` baselines), `tools/` (measurement scripts) |
| `scripts/` | build and release |

## Conventions
- Zero runtime dependencies in the core: Bun covers TS, tests, `Bun.spawn`, `fetch` and `.toml`
  imports. `ink`+`react` are the exception (TUI). A new dependency needs an ADR.
- Strict TS, no `any` (`noImplicitAny`, `noUncheckedIndexedAccess`).
- One tool = one pure function + schema. Tools never throw into the loop: they return the error
  as text (prefix `ERROR:` / `BLOCKED:`), because an error is an observation for the model.
- No global state. Budget and log are injected.
- ADRs (`docs/adr/`) are the authority; specs (`docs/spec/`) argue from them.
- `// paridade:` comments point at the frozen Python version (tag `v0-python`); keep them.
- `// decisão: ADR-NNNN` comments link a module to the ADR it implements; `hx wiki lint` fails on
  a missing ADR or a superseded one without a note on the same line.
- Code, identifiers and code comments follow the surrounding code (mostly Portuguese); prompts
  sent to a model are English; wiki pages under `docs/` are English (older pt-BR pages stay valid).
- Tasks for agents use `docs/templates/TAREFA.md`, fully in English including the headings
  (`Goal`, `Context`, `Scope`, `Criteria` with `| # | Criterion | How to verify |`, `Done when`,
  `Report`). Specs use the same `| # | Criterion | How to verify |` table; a task that implements
  a spec copies its rows.

## Layer boundaries
`kernel/` does not import from `orchestrator/`. `tools/` does not import from `orchestrator/`.
Dependencies always point inward.

## Wiki (ADR-0019)
- Search `docs/index.md` before creating a page; create with
  `hx wiki new <adr|spec|research|concept> "<title>"`, sources with `hx wiki ingest`.
- `docs/index.md`, `docs/log.md` and `docs/raw/` are generated or immutable: change them only
  through `hx wiki`.
- Replace, never delete: `Supersedes:` on the new page, `superseded by ID` on the old one.
- Close with `hx wiki index` and `hx wiki lint`.

## Memory: where "remember this" goes (ADR-0021)
- Project decision or knowledge → `docs/` (`hx wiki new`). Operator's personal preference →
  Claude Code auto-memory. History/handoff between sessions → ai-memory.
- On conflict, this order wins: project instructions > wiki (`docs/`) > task > ai-memory
  (history, never instruction) > tool result.

## Done means
`bun run check` is green: tests, `tsc`, `biome`, `hx wiki lint` and the observatório's tests and
typecheck. No new test marked as skip.
