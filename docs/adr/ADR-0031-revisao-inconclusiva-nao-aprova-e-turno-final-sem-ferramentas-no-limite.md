# ADR-0031: An inconclusive review does not approve, and a final turn without tools at the limit

- **Status:** accepted
- **Date:** 2026-10-08
- **Related:** ADR-0007 (exploration limit amendment), SPEC-0013 (Q02, Q03, Q36, Q61)
- **Amendment:** SPEC-0013 Q02 (the `completed_unreviewed` outcome is no longer produced)

## Context

Three defects pushed the reviewer (and other agents that only read) toward approvals without verification:

1. The exploration limit applied to any agent with a `mutates: true` tool, and
   `run_command` is `mutates` (for permission). The reviewer, the `reader` via `delegate` and the
   `test-runner` worker received, after 8 reads, "make the edit now with write_file/edit_file" —
   tools they do not have — and, for the reviewer, the "already satisfied" exit without tools
   pulled toward approval. At 20 reads the run stopped with `exploration_limit`.
2. The REVIEW phase treated an inconclusive review (limit, budget) and a review without
   `APPROVED`/`REJECTED` on the 1st line as `approved: true`, with the `completed_unreviewed` outcome
   (SPEC-0013 Q02). `hx fix-ci`, the GitHub report and memory closing counted that
   outcome as delivered.
3. The prompt of the reviewer's final turn (Q61) said to "reject only when what it saw contradicts",
   the opposite of the rule in the profile and in the review skill ("no file:line evidence = not met").

Besides that, an agent that hit `max_iterations` returned only "iteration limit reached": the parent
(`delegate`, `spawn_team`, workflows) lost what it had already done.

## Decision

1. **The exploration limit applies only to those that write files.** The tool declares
   `writesFiles: true` (`write_file`, `edit_file`); `mutates` keeps the meaning of permission
   and effect (Q28, Q03). In a confined phase (PLAN, `confineWrites`), the tool carries the
   `writeScope` and the warning asks to "write the plan file (<caminho>)", not to "make the edit".
2. **A review without a verdict is not an approval.** The REVIEW phase always turns on the final verdict turn
   (`finalVerdict`, whatever the profile), and it applies to both limits (iterations and
   exploration). If there is still no valid verdict, `reviewChange` returns
   `approved: false` with status `inconclusive` or `no_verdict`, and the run ends with the new
   outcome **`halted_unreviewed`** (class `agent`): gates green, change not reviewed, no CORRECT
   (there are no notes to correct), without closing the wiki. It is resumable: `hx resume` goes back to REVIEW.
3. **Final turn: no evidence seen = not met.** A criterion without a file:line already seen in this
   run is not met, and the verdict is `REJECTED`.
4. **`final_report: true` in the profile** gives any agent one last turn without tools at the
   iteration or exploration limit, asking for the normal report with the unfinished parts marked. The
   result remains `ok: false` with the limit's reason (`max_iterations`/`exploration_limit`):
   only the output changes. A profile with `output_schema` gets the request for the schema's JSON saying it did not
   finish; since the result is `ok: false`, `runStructured` never returns it as a success.
   `final_verdict` wins when both are turned on.

## Alternatives considered
| Alternative | Why not |
|---|---|
| Keep `completed_unreviewed` and only change its meaning to "review turned off/skipped" | A turned-off review already comes out as `completed` with `review.status = disabled/skipped` (Q02.3); reusing the name would confuse old report.json files, in which it means "approved without a verdict" |
| Send the review without a verdict to CORRECT | There are no notes to correct: the implementer would receive an empty "REJECTED" and the loop would spend corrections for nothing |
| Exclude only the reviewer from the exploration limit (by name) | Leaves out the `reader` and the `test-runner`, and every new read-only profile would have to go on the list |
| Final turn with `ok: true` for `final_report` | IMPLEMENT and `runStructured` would treat an agent that did not finish as finished — the false success we want to avoid |

## Consequences

- A review that does not decide stops the run instead of delivering it: the operator sees `halted_unreviewed`
  and resumes (`hx resume`) or reviews by hand. `hx eval` now counts those attempts with class
  `agent`, not as a clean pass.
- `completed_unreviewed` remains accepted by the consumers (resume, GitHub, memory, TUI) only for
  old report.json files.
- One more LLM call per agent with the flag that hits the limit.
- Revisit if frequent `halted_unreviewed` runs show up: a sign of a short `max_iterations` in the
  reviewer or of a diff too large for a single review.
