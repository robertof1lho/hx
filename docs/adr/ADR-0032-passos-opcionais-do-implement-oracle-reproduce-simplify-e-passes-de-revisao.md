# ADR-0032: Optional steps of implement: oracle, REPRODUCE, SIMPLIFY and review passes

- **Status:** accepted
- **Date:** 2026-10-08
- **Related:** ADR-0003 (deterministic orchestrator), ADR-0030 (judges outside the
  implementer's family), ADR-0031 (an inconclusive review does not approve), SPEC-0013 (Q34 structured output,
  Q36 confined PLAN phase)

## Context

Five new profiles arrived in `.ai/agents/` with `output_schema` (`oracle`, `test-engineer`,
`simplifier`, `security-reviewer`, `silent-failure-hunter`), but the `implement` workflow only
called `main` and `reviewer`: the profiles existed only via `delegate`/`spawn_team`, at the
model's choice. The design (research `agentes/novos-papeis/CONSOLIDADO/DESENHO.md`) recommends wiring them into the
flow by a code rule, each one at a fixed point, and the cost of each (one or more calls to
a strong model per run) calls for the operator to choose.

## Decision

Four optional steps in `implement`, **all off by default** and turned on in
`[workflow]` of `.hx/config.toml` (validated in `src/config/sections.ts`; an unknown key or a
wrong type fails loading; documented, commented out, in the `hx init` template). The code decides
when each step runs and what the result means; the model only delivers the schema's JSON.
A step that fails (LLM error, family `BLOCKED:`, invalid schema, missing profile) becomes an
event and the run proceeds without it; only `BudgetExceeded` still stops the run.

1. **oracle** (`oracle_after_corrections = N`, 0 turns it off, N ≤ `max_correction_loops`): at the
   CORRECT_CHECK in which the loop reaches N (once per escalation round), the `oracle` receives the
   task and, in `<handoff>`, the reason for the correction (gate output or reviewer notes), the diff and
   the run's notes. The JSON (`assessment`, `diagnosis`, `next_steps`, `verify_with`,
   `confidence`) goes in as `## Advisor` in the next CORRECT's handoff. A `blocker` with
   `confidence: high` ends the run with the new outcome **`halted_advisor_blocker`** (class
   `agent`). Events: `oracle_call`, `oracle_advice`, `oracle_blocker`, `oracle_failed`.
2. **REPRODUCE** (`reproduce = true`, `test_paths`): a phase before IMPLEMENT (after PLAN
   with `--plan`). The `test-engineer` writes only in `test_paths` (globs; `confineWrites` gained the
   glob variant) and runs only the project's commands without write git, without chaining or
   redirecting. The orchestrator re-runs each reported command and keeps the test only when the
   command is permitted, the file is in `test_paths`, the report says `fails_on_assertion` and the
   exit is ≠ 0; the others are dropped with a note. In VALIDATE, the kept commands are extra gates
   after the project's, and the kept files are frozen (sha256 and a copy in
   `<runDir>/reproduce/`): edited → the `reproduce-integrity` gate goes red and the orchestrator
   restores the file. Events: `reproduce_start`, `reproduce_test_dropped`, `reproduce_done`,
   `reproduce_failed`, `reproduce_tests_edited`.
3. **SIMPLIFY** (`simplify = true`): after the first green VALIDATE that leads to REVIEW (once
   per run; without review, it does not run). A snapshot of the diff's files (minus the frozen ones), the
   `simplifier` confined to them, the gates again; red or an agent failure restores the
   snapshot and proceeds to REVIEW with the previous state — never to CORRECT. Events:
   `simplify_start`, `simplify_done`, `simplify_reverted`, `simplify_failed`, `simplify_skipped`.
4. **Review passes** (`review_passes = ["security", "silent-failure"]`): in the REVIEW phase, a
   rule over the diff (`selectReviewPasses`) decides each pass — `security` when the diff touches
   `operations/`, `permissions/`, auth, secrets, `.env`, `src/tools/{shell,web,fs}.ts` or
   adds `Bun.spawn`/`exec`/`fetch`/`eval`/`shell`/`process.env`/secret/auth/permission;
   `silent-failure` when it adds `catch`, `?? `, `|| ""` and the like, an empty return,
   fallback/retry, or changes `src/tools/`. An unavailable diff runs all of them. The selected ones run in
   parallel with the `reviewer`. The verdict is computed in code: a pass with `verdict: BLOCK` and a
   `critical`/`high` finding rejects, and the findings become CORRECT notes; a pass that failed neither
   approves nor rejects; an inconclusive review remains `halted_unreviewed` (ADR-0031). Events:
   `review_pass_selected`, `review_pass`, `review_verdict`.

REPRODUCE and SIMPLIFY read and write the project's files on the host: with the `ssh` or
`container` backend they do not run (`workflow_step_unsupported`), like the wiki gate.

## Alternatives considered
| Alternative | Why not |
|---|---|
| Leave the profiles only for `delegate`/`spawn_team` | The model decides whether and when to call them; nothing guarantees the fail-before, the rollback or the diff-based trigger, and `hx eval` cannot count it |
| Turn the steps on by default | Each step costs calls to a strong model per run, and the effect on hx has not been measured yet; the operator turns them on per project |
| Accept the pass's `BLOCK` verdict as it came | The code recomputes it by severity (BLOCK without a critical/high finding does not reject), just as the `reviewer` already does not decide the outcome alone |
| A red SIMPLIFY goes to CORRECT | It would lead the run to correct a change nobody asked for; restoring the snapshot gives back the previous green state |
| Trust the `test-engineer`'s `observed` for the fail-before | It is the model's report; the orchestrator re-runs the command and only an exit ≠ 0 counts |
| Triggering the passes by LLM (triage) | One more call and a non-reproducible judgment; the diff rule is cheap, auditable and testable |

## Consequences

- The operator turns each step on in `[workflow]`; turned off, `implement` is the same as before (same
  phases, same events), and this repository keeps them off.
- `Ctx.gates(specs?)` runs ad hoc gates with the same ceiling as the project's; `Ctx.agent` accepts
  `commands` to keep `run_command` in a confined phase.
- New outcome `halted_advisor_blocker`. SIMPLIFY runs once per run, so a correction
  after a rejection is not simplified again.
- Revisit when there is an `hx eval` baseline with the steps turned on: if the oracle does not reduce
  `halted_max_corrections`, or if the passes produce false rejections, adjust N or the diff
  rule.
