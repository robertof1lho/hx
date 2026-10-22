# ADR-0033: How skills reach the agents inside the run

- **Status:** accepted
- **Date:** 2026-10-08
- **Related:** ADR-0002 (progressive disclosure, amended here), ADR-0026 (embedded floor),
  ADR-0021 (memory), SPEC-0013 (Q10, Q41, Q44)

## Context

ADR-0002 put only each skill's name and description in the prompt (`<available_skills>`) and left the
body to `skill_open`. In the 25 local traces of real runs (2026-10-04 to 10-07; skills kit
`pesquisas/skills/KIT.md`, finding A1), `skill_open` was called **once**, by the `reviewer`
opening its own skill, which was already eager. The bodies of `main.md` and `implementer.md` name
`diagnostico-de-bugs` with the trigger, and even so it was never opened.

At the same time, the whole catalog went to every agent with project context, including profiles
without `skill_open` (the `reviewer` and the `reader` have an explicit tool list without it), and the
operator skills (`hx-*`, for Claude Code, Codex and the CLI) would take up the prefix of every run.

Eager also costs: the `tdd` skill eval (k=3, 2026-10-08) gave +22 p.p. on Haiku 4.5 (~34% more
tokens) and no gain on Sonnet 5 (~12% more tokens; at k=1 it had been ~70%)
(`docs/concepts/fila-de-trabalho.md`, measurements of 2026-10-08).

## Decision

Inside a run, a skill arrives through one of three routes, in this order of guarantee:

1. **E — eager** (`eager_skills` in the profile): the body goes into the system prompt. Only for the skill that
   the profile uses in almost every run (`tdd` in `main`/`implementer`, `orquestracao-de-time` in
   `manager`, `revisao-dois-eixos` in `reviewer`, `pesquisa-com-evidencias` in `researcher`,
   `wiki`/`modelo-de-dominio` in `curator`). A new eager skill only with an eval showing a gain.
2. **T — named in the task**: the text that hx generates or the `manager`/`planner` brief says
   `skill_open("<nome>")` at the moment it applies. Code: the CORRECT handoff names
   `diagnostico-de-bugs` when the same gate fails for the 2nd time in the run
   (`gateFailureFeedback`, count in `state.data.gateFailures`); the `hx fix-ci` task
   (`ciTask`) names `ci-vermelho`; the `orquestracao-de-time` skill and the `planner` say to write
   "follow `refatoracao-ampla`" / `conflitos-de-merge` / `diagnostico-de-bugs` in the child's step or
   task.
3. **C — named in the profile body** with the trigger, and the `<available_skills>` **catalog**:
   the lowest guarantee; they mostly serve the operator and the strong model.

The catalog becomes **per profile**:

- `skills: a, b` in the profile frontmatter (`src/subagents/profiles.ts`): the profile sees only the
  listed ones. Absent = all of the run's skills except operator ones; empty (`skills:`) = none.
  It does not change `eager_skills` nor what `skill_open` opens by name.
- `audience: operator` in the skill frontmatter (`src/skills/loader.ts`): it stays out of the catalog of
  whoever does not list it. The nine `hx-*` are operator skills.
- A profile of the hx loop with an explicit tool list without `skill_open` gets no catalog
  (X4): the `reviewer` and the `reader` no longer see names they cannot open. An empty list (the
  whole registry) and external runtimes stay as before.
- The run's stable context is built once with the default catalog (Q41, cache); each agent of the
  workflow, the manager, the session and the worker get their own (`scopeCatalog`, `catalogBlock`). The
  worker also sees only the skills that its capability grants (Q44).

## Alternatives considered
| Alternative | Why not |
|---|---|
| Keep a single catalog for everyone | Profiles without `skill_open` get names they cannot open; the operator `hx-*` skills bloat the prefix of every run |
| Only `skills:` in the profile, without `audience` | Every profile with `skill_open` would have to list all development skills by hand, and a new skill would be invisible until someone updated all the lists |
| Its own folder for operator skills | Changes the load layers (ADR-0018, ADR-0026) and the packaging just to hide names; a frontmatter field solves it in the same loader |
| Put the catalog in each profile's system prompt | Changes the measured order of the 1st message (Q41) and the end of the cached part; swapping the block keeps the position |
| Make `tdd` eager only for a weak model (X14) | Requires a new eager field conditioned on the model; left for when the eval of the consolidated `tdd` comes out (k=3, Haiku and Sonnet) |

## Consequences

- A new skill states by which route it arrives (E, T or C); without E or T, it can only be counted on outside the run.
- `perfis-repo.test.ts` checks that every skill in `skills:`, `eager_skills` and the profile body
  exists. Today the `planner`, the `researcher` and the `curator` list `skills:`.
- The `memory_*` tools (X3) remain outside the profiles: `run_end` already opens the handoff and
  ai-memory consolidates on its own; no trace showed them missing. Revisit if a run needs to read
  memory in the middle of the work.
- **Trigger to revisit:** traces with `skill_open` of C skills in ≥ 3 runs (route C starts to
  count), or an eval showing a gain from an eager skill only on some of the models.

> **Amendment (2026-10-21) — routing table and inline delivery.** Route T now has a data table,
> `src/skills/routing.ts`: the IMPLEMENT instruction names `refatoracao-ampla` when the task asks for a
> rename, move or retype across files (verb and breadth must both match; ambiguous text fires
> nothing); `ci-vermelho` and `diagnostico-de-bugs` stay where they were. A profile without
> `skill_open` (`main`) could not follow "call skill_open", so the workflow appends the body of each
> skill a route line names (`inlineNamedSkills`); eager skills are not repeated.
