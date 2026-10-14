# ADR-0020: Integrating the wiki into the autonomous implementation and spec flow

- **Status:** accepted
- **Date:** 2026-10-03
- **Related:** ADR-0002, ADR-0003, ADR-0014, ADR-0017, ADR-0019

## Context

ADR-0019 created the wiki (`docs/`, `hx wiki`, lint), but only as a tool: an agent uses
the wiki if it remembers to, and the lint gate in `config.toml` only catches absolute errors. In a 100%
autonomous flow that is not enough, for three reasons measured in the code:

1. Each run's context (`contextBlock()`) did not know the wiki exists; the flow
   instructions lived in `CLAUDE.md`, which `hx run` does not inject (only `AGENTS.md` (until 2026-10-06 in .ai/) and `CONTEXT.md`).
2. An absolute lint gate blocks every run because of someone else's backlog (today 19 old warnings) or
   lets through what the run made worse (warnings do not fail).
3. A page that cites a file that still exists, but whose behavior changed, is invisible
   to any lint rule. Only judgment catches it.

The orchestrator is deterministic (ADR-0003) and the context uses progressive disclosure
(ADR-0002, ADR-0017). The integration must follow both: code decides what can be decided;
an LLM comes in where there is judgment, with no extra call on the happy path.

## Decision

The wiki enters the flow at four points, all in the orchestrator (`src/orchestrator/machine.ts`,
`src/workflows/`), active only when the project has `docs/index.md`, `[wiki].enabled` (default) and
ops on the same filesystem (`local` or `jail`):

1. **Briefing in the context** (`src/wiki/briefing.ts`). A compact catalog (id, status, title,
   path), open proposals and the usage rules. The pages the task names by ID, or
   the `--spec` spec, come in whole, with a byte ceiling. Title words that match the
   task become only a suggested path. No LLM chooses what comes in.
2. **Regression gate in VALIDATE** (`src/wiki/gate.ts`). The harness regenerates `docs/index.md`
   (derived, not demanded from the agent), compares the lint with the baseline taken at the start of the run and
   fails only what the run introduced: any error, plus the `caminho-quebrado`,
   `ref-corpo`, `supersessao`, `status-desconhecido` and `pagina-longa` warnings. `orfa` and the age of
   proposals are left out (punishing creating a page, or depending on the calendar). It only runs with the code
   green; the feedback comes back through the CORRECT that already exists.
3. **Spec closing** (`hx run --spec SPEC-NNNN`). In `implement`, the target spec cannot
   remain `proposta` at the end; the judgment (`implementada` or `parcial`) remains the agent's, the
   harness only requires that it happened and records it in the log when the run concludes.
4. **Impact for the reviewer** (`src/wiki/impact.ts`). From `git status`, the harness lists the live
   pages that cite changed files and were not edited, and passes the list to the reviewer that already
   runs. That is how semantic staleness reaches a judgment at no extra cost.

In addition, the **`spec`** workflow (`src/workflows/spec.ts`, `hx run --workflow spec "<pedido>"`)
develops a SPEC with the `curator` profile: DRAFT → VALIDATE → CORRECT ↺ → REVIEW. VALIDATE is
code: spec completeness (`src/wiki/spec-check.ts`: sections, criteria with "Como se verifica",
no template text nor `<marcadores>`), scope (nothing outside `docs/`) and the same regression
gate. The reviewer is instructed to judge the merit of a spec, not of code.

Every edit to `docs/` in a run becomes an automatic entry in `log.md`. The harness's own
artifacts (the runs directory, the config's `runsDir`) are excluded from the scope and impact analysis.

## Alternatives considered

| Alternative | Why not |
|---|---|
| A DOCS phase with the curator in every run | One LLM call per run, almost always unnecessary. The deterministic gate plus the reviewer cover the common case for free. |
| Absolute lint gate (only the shell gate) | Blocks work because of someone else's backlog; that is the reason for the baseline. The `config.toml` gate remains, for `hx check`. |
| Preload pages by word similarity | Spends context on a guess. Only an explicit ID loads a body; the rest is a suggested path. |
| The orchestrator marking the spec as `implementada` on its own | It would claim fulfillment of criteria it did not verify. It stays with the agent, with review. |
| End-of-task hook that rewrites pages with an LLM | Automation without a human gate is the pattern's most cited failure mode (ADR-0019). |
| Put the flow rules only in `CLAUDE.md` | `hx run` does not inject it. The briefing carries them in the context. |

## Consequences

- Happy path with no extra LLM cost in `implement`: the briefing and the gate are code.
  The worst case is one more correction cycle when the run makes the wiki worse.
- The wiki never gets worse through an autonomous run without someone (gate or reviewer) seeing it, but the old
  backlog stays where it is.
- Known limits: the `--agentic` mode receives the briefing, but not the gate (there is no
  VALIDATE phase); the `ssh` and `container` backends turn the wiki off (the harness reads `docs/` on its own
  disk); the impact depends on the project being a git repository; semantic staleness without a
  path citation remains only with the human.
- Recorded pitfall: the workflow runner treats `DONE` as a terminal sentinel and does not
  execute the phase. Any closing work runs in the last phase before it.
- Trigger to revisit: if the `caminho-quebrado` noise in legitimate runs exceeds one correction
  cycle per run, loosen the rule; if wiki and code diverge without the gate catching it, bring the
  curator in as a conditional phase.
