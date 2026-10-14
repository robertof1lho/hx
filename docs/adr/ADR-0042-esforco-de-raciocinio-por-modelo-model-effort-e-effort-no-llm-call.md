# ADR-0042: Reasoning effort per model: [model_effort] and effort in llm_call

- **Status:** accepted
- **Date:** 2026-10-12
- **Related:** ADR-0011, ADR-0030, ADR-0039

## Context
hx never sent reasoning effort to the model: each `llm_call` ran on the default of the CLIProxy or
of the provider, and the event did not say which it was. The operator asked to see in the observatório the effort of
each call. Since there was no value to show, one first had to be chosen and sent. The
effort changes cost (more output tokens), latency and quality, and therefore has to be explicit and
recorded. Claude's extended reasoning refuses a `temperature` other than 1, and hx sends
`temperature: 0` by default.

## Decision
Effort is configured per model in the `[model_effort]` table of `config.toml`, which binds a glob on the
model id to a `reasoning_effort` in the OpenAI format (`none|minimal|low|medium|high|xhigh`). The
first glob that matches wins, in file order, as in `[quota]`.

```toml
[model_effort]
"claude-opus-*" = "high"
"gpt-*"         = "medium"
```

- The `LLMClient` resolves the effort for the model actually called on each attempt. That is why a
  fallback carries its own model's effort, not the request's.
- With effort, the body carries `reasoning_effort` and omits `temperature`. Without effort, the body stays
  exactly as before.
- `llm_call` always records `effort`: the value sent to the model that answered, or `null`, which
  means the provider's default. Old runs do not have the field, and the observatório reads them as `null`.
  That is true, because hx did not send effort before.
- A value outside the list fails config loading. A wrong effort would change cost without warning.
- The observatório shows `effort=<valor>` in the timeline and `esforço <valor|padrão>` in the header
  of the payload screen.

## Alternatives considered
| Alternative | Why not |
|---|---|
| Effort per profile (agent frontmatter) | The valid effort depends on the model, and a fallback switches the model in the middle of the chain. Per model, the value sent always matches whoever receives it. |
| Only record the effort inferred from the name (`-low`, `-medium`) | Partial data. It does not show the real default and does not let the operator choose. |
| A suffix on the model id, such as `modelo(high)` | Depends on a convention of a specific proxy and breaks price, quota and family, which match by id. |

## Consequences
- It becomes possible to ask for more reasoning only where it pays off, for example for judges, and to see in the trace
  with which effort each call ran.
- With effort, hx no longer pins `temperature: 0` for that model, which gives less
  determinism. The replay tapes of a model with effort need to be re-recorded.
- It depends on the CLIProxy passing `reasoning_effort` through to each provider. A provider that ignores the
  field runs on its default, and `llm_call` shows the effort that was requested, not the effective one.
- Revisit this decision if the proxy starts returning the effective effort in the response, in which case the
  event should record that value, or if a model requires effort per profile.
