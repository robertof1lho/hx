# ADR-0010: CLIProxyAPI in place of litellm

- **Status:** accepted
- **Date:** 2026-08-31
- **Amendment:** revises one row of ADR-0004's alternatives table.
- **Amended by:** ADR-0013 (the caveat "for judging, `claude -p` wins" no longer holds; the rest remains current).

## Context

ADR-0004 rejected "OAuth token to feed the loop" with *"not a supported
path; breaks on any update"*, and concluded that the Claude subscription only
enters as a whole agent (`claude -p`), never as a pluggable model.

Since then: (1) [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI)
packages exactly that path — OAuth login for the Claude, ChatGPT and
Gemini subscriptions, exposed as a local OpenAI-compatible endpoint — maintained by third parties, in
Go, with tested dialect translation. (2) A spike (2026-08-31) confirmed that the
endpoint returns `tool_calls` and `usage` in the format our `AgentLoop` already
consumes, without adaptation. (3) litellm is the core's only non-stdlib dependency.

## Decision

`kernel/llm.py` stops using `litellm` and starts speaking HTTP (`urllib.request`,
stdlib) with the CLIProxy at `http://127.0.0.1:8317/v1`. `runtime = "model"` now
covers everything that comes through the proxy, including Claude-as-completion.

**The `reviewer` stays on `claude -p` (`runtime = "claude_agent"`).** The proxy gives
Claude-as-completion; `claude -p` gives Claude-as-agent, with Claude Code's tools and
compaction. For judging, the second wins — ADR-0004 still
holds for that role.

**Dollar cost is now estimated locally** from `[prices]` in
`config.toml` (partial table: only the models used). The proxy does not return cost. The
official cost number lives in Langfuse (ADR-0011), which derives it from `model +
tokens`. `max_usd` becomes a backstop; the ceilings that bite on the proxy path are
`max_tokens` and `max_llm_calls`.

**Subscription quota becomes per-provider.** With ChatGPT/Gemini/Claude behind the same
proxy, each subscription has its own usage window. `max_subscription_calls` and
`Spend.subscription_calls` become `dict[str, int]`; a model's provider comes from
a glob in `[quota]`. The old `int` format is still accepted (it becomes `{"_default": n}`).

## Alternatives considered

| Option | Pros | Cons | Why not |
|---|---|---|---|
| Keep litellm | already works | non-stdlib dependency; does not solve subscription-as-model | CLIProxy covers both |
| litellm + CLIProxy side by side | gradual transition | two routing layers | no benefit — both speak OpenAI |
| Only `claude -p`, no proxy for Claude | 100% sanctioned path | loses cheap Claude as coder; does not solve ChatGPT/Gemini | the proxy unlocks all three at once |

## Consequences

**Easy:** the core becomes pure stdlib; switching providers means editing `[models]` +
`[quota]`; `runtime: claude_api` remains plan B if the proxy's OAuth
breaks in an OpenAI/Anthropic update.

**Hard:** the proxy path depends on a third-party project and on unofficial OAuth
flows — ToS risk and risk of breaking on update, consciously
accepted here. `max_usd` stops being a real ceiling for the proxy path.

**Operational risk:** proxy down = `LLMError` on every call. `hx doctor`
pings `/v1/models` and warns. Running the proxy as a supervised service is the
operator's responsibility, outside the harness.
