# ADR-0013: Reviewer via CLIProxy (Claude as a model), not `claude -p`

- **Status:** accepted
- **Date:** 2026-08-31
- **Supersede:** ADR-0004 — the decision that the `reviewer` runs in `runtime:
  claude_agent`. ADR-0004 stays recorded as history — its premise ("the
  subscription does not expose completions") no longer holds.
- **Amendment:** ADR-0010 — the caveat that "for judging, `claude -p` wins".
  ADR-0010 remains current regarding the choice of CLIProxy.
- **Note (2026-10-08):** the cross-family invariant now also holds in the model fallback:
  see [ADR-0030](ADR-0030-juizes-nunca-caem-na-familia-do-implementador.md)
  (`avoid_family: implementer`).

## Context

ADR-0004 was born from a fact that was true in Aug/2026: the Claude subscription did not
expose a completion endpoint for our own use, so Claude only entered the harness
as a **whole agent** via `claude -p`. The `reviewer` was the only role that stayed
in that runtime.

The CLIProxy (ADR-0010) changed the fact: `-claude-login` authenticates the subscription and the proxy
now exposes `claude-sonnet-5`, `claude-opus-*` etc. as OpenAI-compatible models
at `localhost:8317`. The validation spike (2026-08-31) confirmed well-formed tool calling and
`usage` for the `gpt-*` models; the `claude-*` ones come in through the same translation.

Two operational facts pushed the decision:

1. **The local `claude` (Claude Code) hits a monthly limit.** `claude -p` shares that
   window. In a real work session, the reviewer via `claude -p` disappears along with
   your interactive Claude Code. The proxy uses the same subscription quota, but the harness
   now accounts for it per completion (ADR-0010), which gives visibility — and the
   `max_subscription_calls[claude]` ceiling protects without depending on the `claude` binary.
2. **A single code path.** With the reviewer on `runtime: model`, every role goes
   through `AgentLoop` + `LLMClient`. `ClaudeAgentRunner`/`ApiClaudeRunner` are no longer
   used by default.

## Decision

`.ai/agents/reviewer.md` goes from `runtime: claude_agent` to `model:
claude-sonnet-5`, with **our** tools (`read_file`, `grep`, `find_files`,
`run_command`) in place of Claude Code's (`Read`, `Glob`, `Bash(...)`).
`run_command` already has `git diff`/`git log` in the allowlist. `eager_skills:
revisao-dois-eixos` stays — now optional (the `model` runtime has `skill_open`),
but kept because the reviewer always uses it.

**Cross-family remains satisfied:** `main = gpt-5.5` (OpenAI family) + `reviewer =
claude-sonnet-5` (Anthropic family). The self-preference bias does not apply.

**`ClaudeAgentRunner` and `ApiClaudeRunner` stay in the code** for whoever wants
`runtime: claude_agent` explicitly (Claude Code's context management for free,
mature tools). They are no longer the default of any profile. If they are used
again, consider a separate and much smaller quota ceiling — each `claude -p` is a whole
invocation, not a completion.

## Alternatives considered

| Option | Pros | Cons | Why not |
|---|---|---|---|
| Keep `reviewer` on `claude -p` (ADR-0004) | Claude Code's tools + compaction for free | depends on the `claude` binary and on the window shared with interactive Claude Code; a second permission surface | the two operational facts above |
| Reviewer on a `gpt-*` model (no Claude) | zero Anthropic account risk | loses the strongest cross-family reviewer; `gpt` reviewing `gpt` reintroduces self-preference | cross-family is a project invariant |
| Reviewer on `claude-opus-*` via proxy | strongest judgment | consumes subscription quota much faster | `sonnet-5` is enough for review; escalating is one frontmatter line |

## Consequences

**Easy:** switching the reviewer's model is one line; the code path is the same as
all the other roles; nothing depends on the `claude` binary being installed or within
quota.

**Hard:** the reviewer loses Claude Code's automatic context management — if a
giant diff review blows the context, it falls into ADR-0007's compaction like
any other loop (acceptable; review is rarely long).

**Risk accepted:** all model traffic now goes through the CLIProxy — a third-party
project over unofficial OAuth flows. Plan B remains `runtime:
claude_api` (ANTHROPIC_API_KEY, billed in dollars) if the proxy's OAuth breaks.

## Calibration adjustment included in this change

The 2026-08-31 validation showed that `max_subscription_calls = { codex = 3, ... }`
— inherited from the `claude -p` era, where `3` meant "3 whole-agent invocations" —
makes a normal task stop at the 3rd completion. Corrected to the scale of
`max_llm_calls` (runaway protection, not a "stingy" ceiling): `{ codex = 300,
claude = 150, gemini = 300 }` in `[budget]`, proportionally larger in
`[budget_agentic]`. The `config.toml` comment was rewritten.
