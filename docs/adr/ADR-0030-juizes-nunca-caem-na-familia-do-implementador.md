# ADR-0030: Judges never fall into the implementer's family

- **Status:** accepted
- **Date:** 2026-10-08
- **Related:** [ADR-0013](ADR-0013-reviewer-via-cliproxy-nao-claude-p.md) (family
  diversity between implementation and review), ADR-0010 (CLIProxy), SPEC-0013 Q54 (fallback chains)

## Context
ADR-0013 fixes as an invariant that whoever judges the change belongs to a different model family than whoever
implemented it, so as not to reintroduce self-preference. Profiles choose the model through the frontmatter's
`model:` (the `reviewer` uses `gpt-5.6-terra`), and the `LLMClient` switches models on 429/5xx
through the `[fallback_models]` chain. The chain was `"gpt-5.6-terra" = ["claude-sonnet-5"]`, and the
implementer and the planner run on Claude. With the Codex quota exhausted (seen on 2026-10-08:
`usage_limit_reached` on `gpt-5.5` and on `gpt-5.6-luna`), the "independent" reviewer became a
Claude reviewing Claude, without any signal in the run. The chain is per model, not per role, so
fixing only the configuration does not prevent another chain, from another project, from doing the same.

## Decision
The profile declares the restriction in the frontmatter, `avoid_family: implementer`, and the `LLMClient`
applies it to every call from that agent (`trace.agent`). Rules:

1. **A model's family.** `[model_families]` (glob on the id → family, first match wins)
   and, without a match, the id's prefix: `claude-*` anthropic; `gpt-*`, `chatgpt-*`, `codex-*`,
   `o<N>*` openai; `gemini-*`, `gemma-*` google; plus deepseek, qwen, meta, mistral, xai,
   moonshot and zhipu. `provedor/modelo` ids use the part after the last `/`. `gpt-oss-*` is
   openai even when served by antigravity: the family is whoever trained the weights, not the route it takes.
2. **The implementer's family.** That of the default model at the time of the call (`models.main`, or
   whatever the TUI switched to) plus that of each model that actually answered for `main` or `implementer`
   in this run, fallback included. If main fell from Claude to Gemini, the judge avoids both.
3. **What is refused.** A model of the implementer's family, a model of unknown family and,
   if the implementer's family is unknown, any model: none of that proves
   diversity. It applies to the requested model and to each fallback. A refused model is not called.
4. **Fail closed.** With no permitted alternative, the call throws a non-fallbackable `LLMError` with
   `BLOCKED:` and `avoid_family` in the message and the status of the last error. Callers already treat
   `LLMError` as `halted_llm_error`: the run is neither approved nor concluded.
5. **Events.** `model_family_blocked` (`agent`, `requested`, `model`, `family`,
   `implementerFamilies`, `reason`) for each refused model; `model_family_exhausted`
   (`agent`, `requested`, `blocked`, `implementerFamilies`, `status`) before the failure; and
   `model_fallback` now carries `agent`, `fromFamily` and `toFamily`.
6. **The reviewer's default chain.** `"gpt-5.6-terra" = ["gemini-3.1-pro-low"]` (extended in the
   2026-10-08 note below), in the floor
   (`DEFAULT_FALLBACK_MODELS`) and in `.hx/config.toml`. `gpt-5.5` is not included: it shares the Codex
   quota with terra.

Profile field: `avoid_family: implementer` (the only accepted value; absent or empty = no
restriction; any other value rejects the profile at load time). It is meant for the `reviewer`, the judges,
the oracle and the security and silent-failure passes. A profile without the field follows the chain
as before.

## Alternatives considered
| Alternative | Why not |
|---|---|
| Only change the `gpt-5.6-terra` chain in the config | Another chain (from another project, from the user, a `[models.profiles]`) silently reintroduces the problem; there is neither an event nor a failure. |
| A fixed rule by role name (`reviewer`, `judge*`) | New judges would have to go into the code; the profile is data (AGENTS.md) and should carry its own restriction. |
| `model_family: different` | "Different from what" stays implicit; `avoid_family: implementer` states the reference and leaves room for another one (e.g. `planner`) without changing the format. |
| Family only through an explicit map in the config | Every project would have to declare the obvious; the prefix covers the CLIProxy ids and the map is left for exceptions (aliases such as `claude-gateway-gemini-*`). |
| Use `[quota]` as the family | Quota is the subscription that pays, not who trained the model (`gpt-oss` goes through antigravity). |
| The implementer's family only from the configured `models.main` | Ignores main's real fallback: a Gemini judge would judge a main that fell to Gemini. |
| Fall back to a same-family model with a warning | Contradicts ADR-0013; a warning in `events.jsonl` does not prevent a biased approval. |

## Consequences
It becomes easy to mark any judge profile with one line and to count, in the observatório and in the evals,
how many times the guard refused or brought down a call. It becomes harder to keep review running
with the non-Claude quotas exhausted at the same time: the run stops in `halted_llm_error` instead of
proceeding with a same-family judge. An unknown family also blocks, so a new model
with an id outside the prefixes needs `[model_families]` before serving a judge. Revisit if
hx comes to have, by design, an implementer from several families in the same run, or if the CLIProxy
exposes the family in `/models` (`owned_by` today says the channel, e.g. `antigravity`, not the family).

## Note (2026-10-08): resilient default models

The Codex quota ran out (429 `usage_limit_reached`, back in ~22 days) and a new project, with
`main = gpt-5.5` and no chain, did not run. No new decision: the rule of item 2 (the
family that served main enters the guard) is applied to the defaults.

- **Default main `claude-sonnet-5-5`** (`DEFAULT_MAIN_MODEL`, in the code and in the
  `hx init` template), chain `["claude-sonnet-5", "claude-haiku-4-5-20251001"]`, **all in main's
  family**: a main fallback in another family would add that family to the guard and block the
  judges' reserve. That is why haiku no longer has its own chain (it went to Gemini).
- **Judges:** `"gpt-5.6-terra" = ["gemini-3.1-pro-low", "gemini-pro-agent"]`, never Claude.
  **Reader** (no guard): `"gpt-oss-120b-medium" = ["gemini-3-flash", "claude-haiku-4-5-20251001"]`.
- **Chain order** (`src/kernel/fallback.ts`, `fallbackOrder`): the requested model's list, in
  order; once exhausted, the own chain of the last one that failed. Before, only the chain of the one that failed counted,
  and the 2nd alternative of a list was never tried. `hx doctor` and the preflight use the same
  order.
- **`hx doctor` probes the models** (`src/kernel/model-probe.ts`): one minimal call per model
  in use, in parallel; it says `ok`, `sem cota` (with the date it comes back), `não servido` or `erro`, and which
  reserve hx will use (respecting this guard). A chain with no usable model fails.
  `--no-probe`/`--offline` skip it.

## Amendment (2026-10-09): `family_guard = "strict" | "prefer"`

**Context.** In run `20261009T002344-b53543` (personal project, `hx run --agentic`) the Codex quota
was exhausted until 31/10 and Gemini's for ~157 h. The `completion-judge` (`gpt-5.6-terra`) fell
to `gpt-oss-120b-medium`, which answered 14 times without calling a tool or `complete_task`; the
loop nudged endlessly, and each call retried both Gemini models with 429. With both families out
of quota for days, the rule of item 4 (fail closed) stops **every** run with a judge until the quota comes back.

**Decision.**

1. **`[models] family_guard`**, `"strict"` or `"prefer"`. `strict` is the behavior above.
   `prefer` first tries all the models of another family in the chain; only when all are
   unusable (remembered cooldown, 429, not served, refused) does it accept a model of the
   implementer's family refused for `same_family`, in chain order, **never** the model that serves
   `main`/`implementer` in this run (the default and the ones that actually served it). An unknown family
   remains refused. There is no strength ranking: the chain says which is the strongest
   (`claude-opus-5-5` when main is `claude-sonnet-5-5`).
2. **Signal.** Each degraded model chosen is emitted in `model_family_degraded` (`agent`,
   `requested`, `model`, `family`, `implementerFamilies`, `reason`, `unusable`). The run records
   `familyDegraded` (agent, request, model, reason) in `report.json` (agentic, workflow and
   legacy) and the warning `julgamento sem independência de família: <agente> julgou com <modelo> (…)`
   in `warnings`, which the final summary prints. The evals exclude or mark those runs through the field.
3. **Defaults.** The embedded default (`DEFAULT_FAMILY_GUARD`) and the `hx init` template are
   `prefer`: the operator values the run staying up, and the loss of independence stays visible in the
   report instead of becoming a `halted_llm_error` for days. This repository's `.hx/config.toml`
   pins `strict`: hx's evals measure the judge and cannot mix families. The `LLMClient` without the
   option remains `strict` (whoever builds it outside the config does not degrade by accident).
4. **The judges' chain.** `"gpt-5.6-terra" = ["gemini-3.1-pro-low", "gemini-pro-agent",
   "claude-opus-5-5"]`. Removed: `gpt-oss-120b-medium` (proved not to act as a judge with tools) and
   `gemini-3.1-flash-lite`. `claude-opus-5-5` is only reachable with `prefer`; with `strict` the
   guard refuses it and the call fails closed without waiting. The reader's chain stays as it is.
5. **`hx doctor`** shows the mode in pt-BR on the `juízes:` line (and `familyGuard` in `--json`); with
   `prefer`, the degraded reserve appears as `o hx vai usar <modelo> (julgamento sem
   independência de família)` instead of failing.

Along with it, with no new decision, two fixes from the same run: the loop stops a profile that requires
`complete_task` after 2 consecutive nudges without a tool (`stalled_no_tool_calls`,
`agent_stalled`; a judge that stalls does not conclude, and the final verdict turn does not run for it), and the
`LLMClient`'s quota memory (SPEC-0013 Q60) now recognizes `model_cooldown` and
`RESOURCE_EXHAUSTED`, remembers the model until the reset stated by the proxy (`reset_seconds`,
`reset_time`, `Resets in …`; a 6 h ceiling per process; without a reset, 15 min) and skips the remembered ones
without a network call (`model_cooldown_skip`, one per remembered model), with the same rule
(`src/kernel/cooldown.ts`) that the doctor's probe uses for `sem cota até <data>`.

**Rejected alternative:** keep `strict` as the embedded default. It protects ADR-0013's invariant
in every project, but a lone operator, with two subscriptions out of quota, goes days without a concluded
agentic run; the mark in the report preserves auditability without stopping work, and whoever needs
the invariant (this repo, evals) declares `strict`.

## Amendment (2026-10-13): Claude ladder in every chain

Owner decision: Anthropic is the main subscription. That is why every role has Claude models in its
chain and every default chain ends in Haiku (`src/config/models.ts`, `DEFAULT_FALLBACK_MODELS`):

- judges (`gpt-5.6-terra`): Gemini Pro (low, agent) → Opus 5.5 → Opus 5 → Haiku 4.5;
- `main` (`claude-sonnet-5-5`, also used by the workers): Opus 5.5 → Opus 5 → Haiku;
- orchestration (`claude-opus-5-5`): Opus 5 → Sonnet 5.5 → Haiku;
- reading (`gpt-oss-120b-medium`): `gemini-3-flash` → Sonnet 5.5 → Haiku.

The Sonnet in the ladder is 5.5; Sonnet 5 was removed from all chains (owner decision, same day). The
judge does not go through Sonnet 5.5 because it is the default `main`; in a project whose `main` is another one
(finance-plan uses Opus 5.5), Sonnet 5.5 enters the judge's chain in place of the `main`'s model.

This ADR's rule still holds: the Claude models only serve a judge after the whole other family and
as degraded judgment (`family_guard = "prefer"`), never the `main`'s own model. `gemini-3-flash` stays out of the judges' chain: it would come in
as the sole judge and turn off the Claude + Gemini panel of ADR-0043, which is more robust.

## Amendment (2026-10-14): `family_guard = "model"` (Claude-first judges)

**Context.** Owner decision: only the Claude subscription is in use. With `prefer`, a judge whose
chain starts in Claude still tries every other-family model first; with `strict`, it never gets a
Claude model. Neither lets this repo run every agent on Claude first with OpenAI only as a fallback,
while still keeping the judge off the implementer's own model.

**Decision.**

1. **Third mode, `[models] family_guard = "model"`.** A guarded judge (`avoid_family: implementer`)
   follows its fallback chain in its normal order, with no reordering by family. It may use any
   model except the implementer's models (`FamilyGuard.implementerModels`: the default `main` and
   every model that actually served `main`/`implementer` in this run). For example, if Sonnet falls
   back to Opus 5.5 for `main`, the judge goes down to Opus 5. A refused candidate is emitted in
   `model_family_blocked` with `reason: "implementer_model"`. If no candidate is left, the call fails
   closed (`model_family_exhausted`, `BLOCKED: …`), as in the other modes.
2. **Unknown families stay refused**, in this mode as in the other two. This covers both an unknown
   candidate (`unknown_family`) and an unknown implementer family (`implementer_family_unknown`).
   The guard compares model ids. It cannot prove that an id it does not recognize is not the
   implementer's model under another name. `[model_families]` resolves this.
3. **Marking.** A judge that answers from the implementer's family gets the same mark as a degraded
   `prefer` judge: `model_family_degraded` with `reason: "family_guard_model"`, `familyDegraded` in
   the reply and in `report.json`, and the warning `julgamento sem independência de família: <agent>
   julgou com <model> (family_guard = "model")`. The run is marked only when that model actually
   answered: a same-family 429 followed by an other-family fallback does not mark the run.
4. **Panel and integration (ADR-0043, ADR-0044), unchanged.** Because the judge is marked, the review
   gets the second judge from `panel_reviewer` (another family; this repo keeps the default
   `gemini-3-flash`), and the change is approved only if both judges approve. Automatic
   integration keeps its rule: `familyDegraded` without a review panel is refused
   (`review_degraded`). So a Claude judge does not block integration by itself when the panel ran
   and approved. With no panel (the panel is unavailable, or an `--agentic` run judged only by a
   Claude `completion-judge`), the branch waits for the owner. C11 is not weakened.
   *Changed 2026-10-21 by the ADR-0044 amendment:* with `family_guard = "model"` the owner has
   accepted same-family review, so an approved review without a panel integrates, marked with the
   warning `same_family_review_accepted`; `prefer` and `strict` keep the refusal.
5. **`hx doctor`** understands the mode. `blockedJudges` allows any known-family candidate except the
   `main` (`same_model` otherwise), the `juízes:` line explains it in pt-BR, and the probe's fallback
   advice follows the chain and marks a same-family reserve as `julgamento sem independência de
   família`.
6. **This repo's `.hx/config.toml`** sets `family_guard = "model"`. In `[models.profiles]`, every judge
   profile (completion-judge, oracle, proposal-arbiter, reviewer, security-reviewer, selection-judge,
   silent-failure-hunter) maps to `claude-opus-5-5` and reader/researcher map to
   `claude-haiku-4-5-20251001`. The chains run the Claude ladder first and OpenAI last
   (`claude-sonnet-5-5`, `claude-opus-5-5` → … → `gpt-5.6-terra`; `claude-haiku-4-5-20251001` →
   `claude-sonnet-5-5`, `gpt-oss-120b-medium`, `gemini-3-flash`). The product defaults are
   unchanged: the profiles in `.ai/agents/` (Charter C4), `DEFAULT_FAMILY_GUARD = "prefer"` and the
   `hx init` template.

**What this means for evals.** Item 3 of the 2026-10-09 amendment pinned `strict` here because evals
cannot mix families in judgment. That no longer holds by default: runs in this repo are judged by
Claude and marked `familyDegraded`. An eval that measures judging across families declares its own
config (`family_guard = "strict"` and an other-family judge), or excludes or marks these runs
through the field, as before.

**Rejected alternative:** use `prefer` with Claude-first chains. `prefer` defers every same-family
candidate until the other family is exhausted, so the judge would still start on OpenAI. That is
the opposite of the owner's decision.

## Amendment (2026-10-14): Sonnet 5 follows Sonnet 5.5

Owner decision: wherever `claude-sonnet-5-5` appears in a fallback chain, `claude-sonnet-5` comes
right after it; in Sonnet 5.5's own chain it is the first reserve. This reverses the 2026-10-13
removal of Sonnet 5 from all chains, both in `DEFAULT_FALLBACK_MODELS` and in this repository's
`.hx/config.toml`. With `family_guard = "model"`, a judge skips Sonnet 5.5 when it is the `main`
model but may use Sonnet 5, which is not an implementer model unless `main` fell back to it.
