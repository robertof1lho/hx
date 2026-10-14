# ADR-0004: Claude by subscription is an agent, not a model

- **Status:** superseded by ADR-0013 (the premise "the subscription does not expose completions" no longer holds; the CLIProxy of ADR-0010 exposes Claude as a model)
- **Date:** 2026-08-30

## Context

We have two sources of capability of different natures:

1. **Open-weights models via API** (GLM, DeepSeek, MiniMax, Qwen) — raw completions
   with tool calling, paid per token. They fit our `AgentLoop`.
2. **Claude subscription** — does not expose a completion endpoint for our own use.
   The official docs are explicit: in `--bare`, Claude Code never reads OAuth credentials nor
   the keychain and requires `ANTHROPIC_API_KEY`. Bare mode does not use the subscription login.
   Extracting the OAuth token to feed LiteLLM is not a supported path.

The sanctioned path for the subscription is `claude -p` (Agent SDK via CLI), without `--bare`.
But `claude -p` **is not a model**: it is a complete agent, with its own loop, its
own tools and its own context management. You hand it a task and
get a result back.

Billing state (verified on 30/08/2026): Anthropic announced on 14/05/2026 that
programmatic use would move to a separate monthly credit, and **paused the change on
15/06/2026**. Help Center article 15036540 still shows the pause notice: for
now, the Agent SDK, `claude -p` and third-party apps keep consuming the subscription's
limits. It is a pause, not a final decision.

## Decision

The agent profile gains the `runtime` field, with three values:

| `runtime` | Executor | Loop | Tools | Scarce resource |
|---|---|---|---|---|
| `model` | `AgentLoop` (ours) | ours | ours, with *least privilege* | dollars (`max_usd`) |
| `claude_agent` | `claude -p` | Claude Code's | Claude Code's (`--allowedTools`) | **quota** (`max_subscription_calls`) |
| `claude_api` | `claude -p` + `ANTHROPIC_API_KEY` | Claude Code's | Claude Code's | dollars |

Consequences for the budget: on the subscription **there is no per-token charge**, so
the `total_cost_usd` from `--output-format json` is recorded as `usd_equivalent` (an order-of-magnitude
reference) and does **not** count toward `max_usd`. The ceiling that applies there is `max_subscription_calls`,
because the quota is shared with your interactive Claude Code: blowing the
harness's budget means being left without Claude Code to work with.

## Alternatives considered

| Option | Pros | Cons | Why not |
|---|---|---|---|
| OAuth token in LiteLLM | Claude as a model in our loop | not a supported path; breaks on any update | discarded |
| API key only for Claude | predictable, no quota | pays for what the subscription already covers | becomes `claude_api`, not the default |
| Open-weights only | cheaper | loses the strongest reviewer | a profile per role solves it |
| `runtime` in the profile | switching is 1 line of markdown | two budget semantics in the code | **chosen** |

## Consequences

**Easy:** switching any role between subscription and API by editing one frontmatter line.
If Anthropic resumes the billing change, `runtime: claude_agent` → `claude_api`
and the harness's economics keep working (Reversibility).

**Hard:** `claude_agent` profiles do not respect our `ToolRegistry` — the tools are
Claude Code's, controlled by `--allowedTools`. Two permission surfaces to
maintain. Accepted: in exchange we get Claude Code's context management for free.

**Operational caution:** each `claude -p` can consume hundreds of thousands of tokens of the
quota. `max_subscription_calls = 3` is deliberately stingy.
