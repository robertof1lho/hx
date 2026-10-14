# ADR-0034: Judges in agentic mode: completion phase and best-of-N

- **Status:** accepted
- **Date:** 2026-10-08
- **Related:** ADR-0006 (the orchestrator is the model), ADR-0030 (judges outside the
  implementer's family), ADR-0031 (an inconclusive review does not approve), SPEC-0013 (Q30, Q34, Q52)

## Context

The `completion-judge` and `selection-judge` profiles exist (ADR-0030), but they only ran when the
`manager` called them through `delegate`. Three gaps remained in `--agentic`:

1. The run ended `completed` based on what the manager and the children reported, as long as the last
   `commit` passed and no delegation had failed (Q52). A `REJECTED` from the `reviewer` or an
   `INCOMPLETE` from the `completion-judge`, followed by a green `commit`, also ended up `completed`.
2. `spawn_team` with `isolation: "worktree"` applies **all** the patches. There was no "generate N
   attempts of the same task and apply one" mode: the bottleneck of best-of-N is selection (7–15 p.p. between
   the oracle and the chosen one), and LLM judges have a position bias of up to 14 p.p.
3. `commit` did not return the sha it created; the manager's profile asked for the hash "when known".

The complete design and the sources are in `pesquisas/agentes/juizes/DESENHO.md` (§7, R1, R2, R7,
R8), outside this repository.

## Decision

1. **Completion phase (R1).** When the manager finishes well and the outcome ledger would give
   `completed`, the orchestrator runs the `completion-judge` over the final workspace
   (`src/orchestrator/completion.ts`), via `runStructured` (validated schema). On by default
   when the profile exists; `[agentic] completion_judge = false` turns it off.
   - `COMPLETE` → `completed`.
   - `INCOMPLETE` → the `missing` goes back to the manager as a follow-up turn in the same conversation, up to
     `[agentic] completion_followups` times (default 1); then it judges again.
   - `INCOMPLETE` after the follow-ups, `BLOCKED` or a judge that fails (provider error, schema,
     iterations, family `BLOCKED:`, ADR-0030) → new outcome **`halted_incomplete`** (class
     `agent`, or that of the HTTP error), with `incomplete.judge = {verdict, missing?, reason?}` in
     `report.json` and in `agentic_run_end`. `verdict` is `INCOMPLETE`, `BLOCKED` or `FAILED`.
2. **No narrative (R8).** The judge receives only the original task in `<task>`, `Base:` (HEAD at the start
   of the run, read by `Operations`), the diff since the base (the manager's commits included, new
   files included) and the tampering check. No agent report or transcript.
3. **Tampering in code (R7).** `src/validation/tamper.ts` classifies each file of the diff as
   `test`, `oracle`, `gate_config` or `ci` and lists the added lines that skip or isolate a test
   (`.skip`, `.only`, `xit`, `@pytest.mark.skip`…). The list goes to the judge and to the
   `completion_tamper_check` event; the judge decides whether the change is legitimate.
4. **A delegated verdict counts.** `delegate_done`/`child_done` carry `verdict` when the report
   has one: JSON with `verdict` (`COMPLETE`/`INCOMPLETE`/`BLOCKED`) from any profile, or
   `APPROVED`/`REJECTED` on the 1st line only from a profile with `avoid_family: implementer`. The
   `AgenticLedger` keeps the last verdict per agent; a pending negative → `halted_incomplete`,
   and a later `commit` does not cover it. A later positive verdict from the same agent clears it.
5. **Best-of-N (R2): `spawn_team` with `select: "best"`.** No new tool. All
   assignments have the SAME `task` (the agents may vary); it requires a worktree and the
   `selection-judge` profile, otherwise an error before any child runs.
   - Each candidate runs in its own worktree; the gates run in code in each one; whoever fails,
     changes nothing or ends with a failure is out before the judge.
   - The survivors receive shuffled neutral ids (`C1`…; injectable `random`, fixed seed
     in the tests) and are moved (`git worktree move`) to a judging directory with
     `patches/<id>.patch`; the judge's probes stay in `<id>/hx-probes/` and go away with the directory.
   - The judge is called twice, the second time with the order reversed. Only the same id in both is
     applied; disagreement, `NONE` in both, an unknown id, a judge that fails or a patch that does not
     apply → nothing applied, and the tool returns `ERROR: best-of-N applied nothing: <motivo>`.
   - `selection` event (`applied`, `reason`, `winners`, `discarded`). The outcome ledger ignores
     the candidates' `child_done` (`candidate: true`) and counts the selection as the
     `spawn_team:select` delegation: a selection without a winner with no later one that applies →
     `halted_delegation_failed`.
6. **Sha in the commit.** `commit` returns `ok: committed sha <sha completo> — <portões>`; without a
   readable sha, `(sha unknown: …)`.

## Alternatives considered
| Alternative | Why not |
|---|---|
| New tool `spawn_candidates` | Requires catalog, lint, TUI, `run_inspect` and the memory exporter; the mode fits in `spawn_team`, which already has worktree, per-child spend and cleanup |
| Reuse `halted_delegation_failed` for the judge | Mixes "the delegated work did not finish" with "a judge said the task is not ready"; the operator and `hx eval` need to tell them apart |
| Failed judge → `completed` with a warning | Fails open; the design requires failing closed (T6) |
| Accept the winner of the 1st call when the two disagree | Position bias is the reason for swapping the order; disagreement is lack of evidence |
| Pass the manager's report to the judge under "claims" | R8 allows it, but the judge already reads the workspace and runs the tests; the report only anchors the verdict |

## Consequences

- Every `--agentic` run with the `completion-judge` profile pays one (or two, with a follow-up) round
  of the judge; `[agentic] completion_judge = false` goes back to the previous behavior.
- `halted_incomplete` is a new outcome: TUI, `hx eval`, GitHub and the memory handoff treat it
  like any outcome other than `completed` (failure). It is not resumable by `hx resume`, which only
  resumes workflows.
- Best-of-N costs N candidates + 2 judge calls, with 30% of the budget split by N+2.
- Deferred: `[models].judge` and out-of-family fallback (R4), measuring the judge's FPR/FNR in `hx eval`
  (R6), the `selection-judge`'s `write_paths` in the jail (R9) and the "best by execution with
  `confidence: low`" fallback when the two orders disagree (R2) — today disagreement applies nothing.
- Revisit if `halted_incomplete` shows up in runs that the `hx eval` oracle approves (judge false
  negative) or if disagreement between orders is frequent.
