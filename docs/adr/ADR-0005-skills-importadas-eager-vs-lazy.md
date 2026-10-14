# ADR-0005: Skills imported from third parties, and the eager/lazy distinction

- **Status:** accepted
- **Date:** 2026-08-30

## Context

The `mattpocock/skills` repository (MIT, ~240k stars) offers engineering
disciplines as `SKILL.md` — the same frontmatter format (`name`/`description`) that
our `skills/loader.py` already reads. Two things do not map directly:

1. It distinguishes **user-invoked** skills (a command the human types, such as
   orchestrating a whole flow) from **model-invoked** ones (a reusable discipline that
   the agent opens on its own). Our harness is headless by default — there is no human
   typing `/command` during an `hx run`. Its user-invoked skills (`grill-me`,
   `to-tickets`, `triage`, `wayfinder`) assume back-and-forth interaction with a
   human or an issue tracker (GitHub/Linear) that we do not have.
2. Its `code-review` skill assumes Claude Code's native `Agent` tool to run
   two sub-reviews in parallel. Our `delegate` is sequential and points at profiles
   named in `.ai/agents/` — there is no "generic ad-hoc sub-agent".
3. Our `reviewer` runs in `runtime: claude_agent` (ADR-0004) — it does NOT have access to
   our `skill_open` tool, because inside a `claude -p` the tools are
   Claude Code's, not ours. One of our skills only reaches it if it is **delivered via
   `--append-system-prompt`**, not cataloged for on-demand opening.

## Decision

**Import by rewriting, not by copying.** We adapted five disciplines to our
vocabulary, tools and language, as new files in `.ai/skills/`: `tdd`,
`diagnostico-de-bugs`, `revisao-dois-eixos` (two sequential passes instead of two
parallel sub-agents — one component fewer, same benefit of not letting one axis
mask the other), `pesquisa-com-evidencias`, plus two supporting ones (`modelo-de-dominio`,
`modulos-profundos`) and the `.ai/CONTEXT.md` artifact that the first one maintains.

**`eager_skills` in the profile frontmatter** (new field) solves the
`reviewer` problem: the body of the skill listed there is concatenated to the `system_prompt` when
the profile is built, BEFORE running, by both runtimes alike
(`Orchestrator.with_eager_skills`). An eager skill costs tokens every time, so it only
makes sense for a skill the profile will almost always need:

| Profile | Eager skill | Why eager and not lazy |
|---|---|---|
| `main` | `tdd` | used in most tasks with verifiable behavior |
| `researcher` | `pesquisa-com-evidencias` | it is the only discipline it follows |
| `reviewer` | `revisao-dois-eixos` | **mandatory** — `runtime=claude_agent` has no `skill_open` |

`diagnostico-de-bugs` and `modulos-profundos` stay **lazy** (catalog, opened via
`skill_open`): useful, but not in every task — paying the cost only when `main` decides
it needs them preserves the progressive disclosure of ADR-0002.

## What was left out, and why (mapped to the triggers of SPEC-0001 §7)

| Source skill | Why not now | Trigger to reconsider |
|---|---|---|
| `triage`, `wayfinder`, `to-tickets` | depend on an issue tracker (GitHub/Linear) | when we integrate a tracker tool |
| `grill-me`, `grill-with-docs`, `to-questionnaire` | synchronous human-agent interview; our `main` runs headless | if we open an interactive mode before `hx run` |
| `handoff` | already covered by `state.json`/`NOTES.md`/`report.json` | if handoff between distinct executions becomes a real need |
| `improve-codebase-architecture` | heavy periodic scan, produces HTML — more component than the MVP needs | when `hx check` is not enough for architectural health |
| `wizard`, `prototype` | produce an artifact for a human to execute/decide interactively, outside the deterministic loop | if a recurring task of that kind comes up |
| `writing-for-agents` | meta-skill about how to write skills — useful for us humans writing `.ai/`, not for the agent at runtime | occasional reading reference, not integrated |

## Consequences

**Easy:** switching `eager_skills` to `lazy` (or vice versa) by editing one line of
frontmatter — reversible without touching code. Adding the next adapted skill means creating
a folder.

**Hard:** eager skills not tested with `hx doctor`/unit tests that check the
expected text in the prompt (done for the three here — see `tests/test_eager_skills.py`)
can silently diverge from what the profile actually receives.

**Maintenance caution:** the content is ours, not an automatic mirror of upstream.
If `mattpocock/skills` evolves the discipline, the update here is manual.
