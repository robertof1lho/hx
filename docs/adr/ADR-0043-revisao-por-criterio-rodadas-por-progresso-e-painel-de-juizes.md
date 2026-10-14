# ADR-0043: Per-criterion review, rounds by progress and a judge panel

- **Status:** accepted
- **Date:** 2026-10-13
- **Related:** ADR-0024, ADR-0030, ADR-0031, ADR-0032

## Context
The finance-plan runs `20261013T010245-02bffc` (t32) and `20261013T010250-0cf6b3` (t30), both of
`implement` without a manager, reviewed 4 times each. In every review the reviewer re-verified
all the criteria from scratch (N1…N6 and C1 in t32; the same in t30, with A7), even though only C1 (A7 in t30)
failed in each one. The loop stopped at the fixed ceiling `max_correction_loops = 3`. The ceiling did not look at whether the
round had made progress: it cuts a run that was converging and lets one that has already stalled keep spinning.

On the same day, every review ran on `claude-opus-5-5`, the implementer's family
(`model_family_degraded`, ADR-0030 `prefer`). `gpt-5.6-terra` was out of quota until 2026-10-31 and
Gemini Pro until 2026-10-15. The review approved without any independent judge.

Probe of 2026-10-13 through the local CLIProxy:

| Model | Result |
|---|---|
| `gemini-3-flash` | answers and calls a tool correctly (1.1 s, `read_file` with valid arguments) |
| `gemini-3.8-flash-high` | no quota |
| `gemini-3.6-flash-high`, `gemini-3.7-flash-high` | 404 |
| `gpt-oss-120b-medium` | passes in an isolated call with a tool, but stalled as a judge in a long loop (run b53543) |

ADR-0024's 2026-10-13 amendment already covers another case: the failing point depends on a blocked
action (`halted_needs_authority`). This decision deals with the loop when the block is not the cause.

## Decision
The `implement` review becomes per criterion and evidence-based. Correction rounds continue
while the set of failing criteria shrinks. When the reviewer runs without family
independence, approving requires two judges.

**Per-criterion ledger** (`src/prompts/review.ts`, `src/workflows/ledger.ts`):
- The reviewer ends the response with a ```` ```criteria ```` block. The block has one JSON line
  `{id, verdict: met|unmet|partial, evidence}` per task criterion and one per blocking finding
  (`S1`, `S2`…). The 1st line `APPROVED`/`REJECTED` remains.
- An `unmet`/`partial` without `arquivo:linha` in the evidence is invalid. The reviewer gets a request to
  fix it, only once. Whatever remains without evidence becomes `met`, with the
  `review_invalid_rejection` event. A `REJECTED` without any failing line gets the same
  treatment. The ledger decides: approved exactly when no line fails with evidence.
- The ledger lives in `state.data.reviewLedger` (goes to `state.json`, survives `hx resume`). It
  keeps, per review, the number, the verdict, the failing ids and the reviewed git tree
  (`git write-tree` on a copy of the index), and, per criterion, the history of verdicts and evidence.
  Each review with a ledger emits `review_ledger`.
- A reviewer without a `criteria` block (old or project profile) follows the legacy path, with
  only the 1st line counting.

**Re-review by delta:** from the 2nd review on, the request to the reviewer gains the
`## Re-review` block. The block carries the previous ledger (first the failing lines, with the review since
which they have been failing) and the diff since the previous review, computed against the tree recorded in it. The
reviewer first confirms each line that was failing. Then it does a short regression pass: it only
flags a met line that the delta touched or broke. The whole diff remains in the request. The
CORRECT handoff gains `## Failing criteria`: each failing criterion, for how many reviews, and the
reviewer's evidence. ADR-0024's section with what has already been blocked remains.

**Rounds by progress** (CORRECT_CHECK):
1. `halted_needs_authority` (ADR-0024 amendment) is evaluated first and wins.
2. Safety ceiling: `[budget] max_review_rounds` (default 8) correction rounds in the run, from
   gates or from review. When reached, the run exits with `halted_max_corrections` and the
   `correction_cap` event.
3. When the CORRECT_CHECK comes from a REVIEW that rejected through the ledger, the number of failing
   criteria is compared with that of the previous review that also rejected through the ledger:
   - if it dropped strictly, it continues;
   - if it did not drop, it is a stall (`review_stalled`). The same set, or another of the same size or
     larger, counts as a stall. On the first stall the next CORRECT escalates to `models.strong`,
     once (`max_model_escalations`), when it exists and differs from the current model. With no
     escalation possible, the run exits with `halted_no_progress`, and the reason names the criteria
     that still fail and since which review (`noProgress` in the report).
4. A red gate, or a rejection without a ledger, keeps the fixed ceiling: `max_correction_loops` consecutive
   rounds of that kind, then escalation, then `halted_max_corrections`. The counter resets on
   each review that rejects through the ledger. This is where `max_correction_loops` still applies.

**Two-judge panel** (`src/orchestrator/review.ts`): when the LLMClient serves the reviewer with the
implementer's family (`model_family_degraded` for that agent during the review), the same request
goes to a second judge. It is the first model of `[models] panel_reviewer` (default
`["gemini-3-flash"]`, `[]` turns it off) that meets all of these conditions:
- has a known family different from that of the degraded judge;
- is not in the LLMClient's quota memory (`unavailable`);
- concludes with a verdict and without degrading.

The panel's rules:
- Approval requires both to approve.
- Each judge goes through the evidence rule.
- The ledgers are merged: a criterion fails if either judge rejects it with evidence, and the
  pieces of evidence go together, marked with the judge.
- The panel emits `review_panel {judges, verdicts, approved}`, and the report gains `reviewPanels`.
- Without a usable second judge, the single degraded review remains, with the usual warning and the
  `review_panel_unavailable` event.
- When the reviewer is again served by the other family, the panel does not run.

## Alternatives considered
| Alternative | Why not |
|---|---|
| Raise `max_correction_loops` | Keeps the defect: the ceiling stays blind to progress and only spends more stalled rounds |
| Stop only with the exact same set in two reviews | A swap of criteria of the same size (C1 leaves, C2 enters) would spin endlessly up to the safety ceiling |
| A rejection without evidence keeps rejecting | It is the loop we want to avoid: the implementer has nothing to fix and repeats the round |
| Panel always on | Doubles the cost of review when the independent family is already judging |
| `gpt-oss-120b-medium` as the second judge | Stalled as a judge in a long loop (run b53543) |
| Re-review with only the delta diff | The reviewer loses the context for regression; the delta goes along with the whole diff |

## Consequences
- The reviewer spends fewer rounds confirming what has already passed. The implementer knows which criteria
  have been failing for several reviews and that it needs to change approach.
- A run that converges goes past the old ceiling of 3 corrections. A stalled run stops at the 2nd review without
  a drop, or at the 3rd when there is `models.strong`.
- The reviewer needs to produce the `criteria` block. A project profile without it falls into the legacy
  path, with a fixed ceiling.
- Merging the ledgers depends on both judges using the same ids. A task with a
  `Criteria` table guarantees that; without a table, the two judges' `C1…` ids may not match.
- The observatório shows `review_ledger` (`1/7 falhando (C1 há 3 rodadas)`) and `review_panel` in the
  review tab of the run detail.
- Revisit when: the independent family comes back for good (the panel becomes rare), or when the
  evals show that the "strictly fewer" rule stops runs that would have converged.
