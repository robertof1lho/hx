---
name: planejamento
description: Planning before the first edit - settle every decision the implementer cannot make alone and write it as a PLAN-phase plan, a spec's §Plano or TAREFA tasks. Use when a request is underspecified or has several plausible implementations; when an agreed direction must become a plan, a §Plano or tasks for workers.
---
# Planning: decide once, so the implementer does not have to

A plan is the set of decisions the implementer cannot make alone, grounded in code you read. It
is done when an agent that sees only the plan and the repository can run every step without a
design choice and can tell when each step is done. A line that decides nothing ("handle errors",
"update as needed") is a gap; a function body the signature and the test already determine is
code written in the wrong place. Scale the plan to the change: a one-file fix is a few lines.

| Where you are | What the plan becomes |
|---|---|
| `planner`, PLAN phase (`hx run --plan`) | the plan file the instruction names, in the format it gives |
| `manager` or `main`, before delegating | one task per slice, in `docs/templates/TAREFA.md` shape |
| writing a spec (`spec` workflow, `wiki` skill) | its `## 6. Plano` table, only when the work splits into tasks |

**Tools.** `read_file`, `grep`, `find_files` and the `<wiki>` catalog for facts; when your profile
has them, `delegate` to `researcher` (outside knowledge) or `reader` (cheap listings) with one
precise question each, and `note_append` for decisions so they survive compaction;
`skill_open modelo-de-dominio` for glossary terms and contexts, `skill_open modulos-profundos`
when new behaviour has no obvious home.

## Procedure

1. **State the goal as evidence.** Rewrite the request as results that will be true: files that
   exist, commands with their expected output, behaviour someone sees, a threshold when the domain
   has one (`p95 < 250 ms over 3 runs`). Turn an activity ("investigate", "improve") into the
   result it should produce. Read the ADRs and specs `<wiki>` lists for the area first; they win.
   *Done when:* the goal fits in three lines, each checkable by a command or an inspection, in
   glossary terms.
2. **Settle facts by reading.** Locations, signatures, configs and current behaviour are found in
   the repository, never asked. Every path, symbol and signature the plan names was read in this
   session and is cited as `file:line`; mark anything unconfirmed `unverified`. Prefer existing
   code to reuse over new code.
   *Done when:* every criterion maps to a `file:line` that will change or already satisfies it.
3. **Decide the rest with defaults.** For each choice the code does not settle (scope edge,
   trade-off, behaviour the request is silent on), take the smallest reversible option the
   evidence supports and write it with its reason. For an assumption that may fail during
   execution, pre-decide the fallback: `if X turns out false, do Y`. Nobody answers mid-run, so a
   choice stays open only when it changes product behaviour, security or relevant cost, or cannot
   be undone: record it as an open question with options and your recommendation (at most three,
   ordered scope > security > user-visible behaviour > technical). Plan up to an irreversible
   step and stop there; past any other open question, continue on the recommendation.
   *Done when:* every decision has a reason and every open question names a recommended option.
4. **Write the criteria.** One row per observable behaviour: `| # | Criterion | How to verify |` in
   a task, `| # | Critério | Como se verifica |` in a spec (pt-BR; event rows may use EARS,
   `QUANDO <gatilho>, O SISTEMA DEVE <resposta>`). Inherit the spec's IDs. At least one row checks
   the new behaviour with a concrete input and expected output, not only "the suite passes"; the
   failure inputs the goal implies (empty, missing, conflicting) get rows when they are likely.
   *Done when:* every verification cell names a test, a command with expected output or a
   `file:line`.
5. **Slice vertically.** Each slice delivers one observable piece end to end (failing test →
   code → wiring) and is verifiable alone. Fold setup, config and docs into the slice that needs
   them; split only where a reviewer could reject one slice and approve its neighbour. A prefactor
   that makes the change easy goes first. A mechanical change that breaks every caller at once
   (rename, retype) goes expand → migrate callers in batches → contract; write "follow
   `refatoracao-ampla`" into that slice's step or task, since the implementer opens a skill only
   when its task names it. When one slice produces
   a name, type or signature that another consumes, write it identically in both.
   *Done when:* every criterion is in a slice, parallel slices change disjoint files, and each
   slice names what it depends on.
6. **Write the output** for where you are (table above).
   - **§Plano**: skip it for a single slice. Otherwise one row per slice:

     ```markdown
     | T# | Critérios | Altere | Depende |
     |---|---|---|---|
     | T1 | F1, F2 | `src/billing/invoice.ts`, `test/billing/invoice.test.ts` | — |
     | T2 | F3 | `src/billing/invoice.ts` | T1 |
     ```

     A task's wave is one more than the highest wave in its `Depende`; one wave runs in parallel.
     `hx wiki lint` (`dominio-coerente`) fails a criterion with no task, a file in two tasks of
     one wave, and an unknown or circular dependency.
   - **TAREFA task**: `Goal`, `Context` (paths and known deviations with `file:line`, pointed to,
     not copied), `Scope` (`Change:` / `Read:` / `Keep:`), `Criteria`, `Done when`, `Report`. A
     §Plano row becomes one task: its `Critérios` rows are copied under the English header and its
     `Altere` files become `Change:`, unchanged. A task closing a spec adds the `W1` criterion and
     runs with `--spec SPEC-NNNN`.
   *Done when:* a worker could start from each task alone, and a §Plano gets no
   `dominio-coerente` error from `hx wiki lint`.
7. **Review against the goal.** Re-read the plan as its implementer: every criterion covered;
   every step decides something and states how it is verified; names and signatures match across
   slices; no "as discussed" (the reader has only the plan); no section that decides nothing
   (alternatives, future work). In the PLAN phase and in a spec, a change you would make becomes
   a step. *Done when:* the review finds nothing left to fix.

## Output

Plan and tasks in English (an agent reads them); spec pages in pt-BR. Report to the operator in
pt-BR: goal, decisions with reasons, slices in order, open questions (or `Nenhuma.`).
