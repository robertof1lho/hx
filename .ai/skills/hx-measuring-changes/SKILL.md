---
name: hx-measuring-changes
description: Measure whether a change to hx - prompt, skill, profile, model or kernel - helped or hurt - prove the oracles, run at k>=3 on one fixed model, compare with a versioned baseline on pass rate, false approvals and tokens. Use when a change claims to improve agent outcomes or must not regress them; when adding an eval case; when recording or comparing a baseline.
audience: operator
---
# Measuring changes to hx

An eval answers one question only when the oracle discriminates, the model is the same on both
sides and the sample is large enough to separate signal from noise. k=1 shows a direction,
not a result: at k=3 the `tdd` skill gave Haiku +22 p.p. and Sonnet nothing, an effect that one
model or one repetition would have misread. Writing the prompt itself is `hx-writing-prompts`; reading one
run is `hx-observing-runs`.

## Steps

1. **Write the hypothesis first.** What changes, on which model, on which cases, which metric
   moves and by how much (for example "with the skill, Haiku solves at least 2 more of 9 runs
   without raising mean tokens more than 25%"). Done when it is written in the spec or task
   that motivates the change, before any run.
2. **Pick the instrument.**

   | Change | Command |
   |---|---|
   | profile, prompt string, workflow, kernel | `hx eval observatorio [--only <ids>]`: real tasks, hidden tests, reviewer on |
   | one skill | `hx eval skills <skill> [--models a,b] [--arms with,without]`: the same scenarios with and without the skill in the catalog |
   | nothing exercises the change | a new case: `task.md`, `repo/`, `oracle/`, `reference/`, `check.sh` (layout in `evals/README.md`); hidden tests use only the task's public contract |

   Done when the command and the case ids are fixed.
3. **Prove the oracles.** `hx eval <suite> --check-oracles` or `hx eval skills [skill]
   --check-oracles` (no agent, no cost) must show `inicial exit≠0` and `referência exit=0` for
   every case. A case that passes on the initial tree measures nothing. Done when every case
   discriminates.
4. **Fix the model.** Suite runs use the model of the suite's overlay
   (`evals/<suite>/overlay/config.toml`), including its `[fallback_models]` chain; skill runs
   use `--models` with an empty chain. A fallback silently swaps the model, so check the
   `model_fallback` events of the results (`evals/results/<ts>/`) before trusting a number.
   Done when both sides ran on the model the hypothesis names.
5. **Run both sides at k ≥ 3.** Same cases, same `--only`, same model, `--repeat 3` or more;
   `--budget-usd` caps each attempt. Keep the `jail` backend: a case with `reference/` refuses
   `local`, where the solution would be readable. Done when both sides finished with no
   attempt excluded for provider or config failure; rerun the excluded ones.
6. **Compare.** `hx eval --compare <A> <B>` (baseline JSON or results JSONL) reports pass@1,
   cost and a bootstrap interval: `regressão` when pass@1 drops by more than one task or cost
   rises more than 25%, `dentro do ruído` when both intervals contain zero. Cost is USD when
   both sides report it and tokens otherwise (the subscription proxy reports USD 0). The
   verdict ignores false approvals: read `falseApprovals` (reviewer `APPROVED` while the oracle
   failed) in each summary yourself. For a skill, the summary gives the with − without delta
   per model. Done when pass rate, false approvals and mean tokens are stated for both sides.
7. **Record.** `--baseline evals/baselines/baseline-<suite>-<sha>.json` (`<sha>` becomes the
   hx commit) writes the hx sha, suite, `repeat` and summary, but not the model: name the
   model in the commit message and in the spec. Commit the baseline in the same change; an
   untracked baseline cannot be compared later. Write the result, with the numbers, into the
   spec or ADR from step 1. Done when the baseline is versioned and the spec cites it.

## Long-term signal

`hx stats --keep-rate [--since 30d]` measures how many lines hx commits added are still in the
code (git blame): a slow check that agent output survives review and later edits.

## Report

Hypothesis; suite, cases, model and k; for each side pass rate, false approvals and mean tokens;
the compare verdict; the baseline path; whether the hypothesis held.
