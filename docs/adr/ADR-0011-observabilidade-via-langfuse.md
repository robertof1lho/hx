# ADR-0011: Observability of model usage via self-hosted Langfuse

- **Status:** accepted
- **Date:** 2026-08-31

## Context

The [Gaps and triggers](../concepts/lacunas-e-gatilhos.md) page listed "Langfuse/Phoenix" as an open gap,
with the trigger "when `events.jsonl` is no longer enough to debug cost".
With the CLIProxy (ADR-0010), the dollar cost no longer comes ready from the provider —
it is now estimated locally from a partial table. This brings the trigger forward:
we want the cost number derived from a maintained price table, with
visualization per run/model/agent, without reimplementing that in the harness.

LangSmith was considered and discarded: it is SaaS, sends every prompt and completion
to LangChain's cloud, and pulls in the LangChain ecosystem (which the harness does not use).
It contradicts the stance "run on your infra, point only at what you trust".

## Decision

**Self-hosted Langfuse**, integrated as an **`EventLog` plugin, never a dependency
of the core.** `EventLog.emit()` calls an optional list of subscribers with each
record; the `LangfuseExporter` is registered only when `[observability].enabled =
true`. The `langfuse` SDK is in `[project.optional-dependencies].observability` and is
imported only inside `LangfuseExporter.from_config()`.

- **The official cost lives in Langfuse** (price table per model, derived from
  `model + tokens`). `report.json` and `max_usd` use the local estimate from
  `[prices]` — a backstop, not the source of truth.
- **Soft warnings stay in the harness.** `[budget].warn_usd` / `warn_tokens` emit
  `budget_warning` at runtime (they do not stop). It is the "would like a usage warning in the
  Budget" without bringing Langfuse into the loop.
- **An exporter failure never brings down work.** `EventLog.emit` catches it, writes
  to `stderr`, does not re-emit an event (recursion), does not propagate.
- **Data stays on the operator's machine.** Bringing up Langfuse (docker compose) is
  operations, not code — outside the scope of this decision.

> **Amendment (2026-10-01) — SDK v5 (OpenTelemetry) and correlation with the shim.** The
> exporter uses `@langfuse/tracing` + `@langfuse/otel` +
> `@opentelemetry/sdk-trace-node` (optional), requiring a Langfuse v3+ server.
> The root trace is born with `traceId = langfuseTraceId(runId)` (sha256 of the runId,
> 32 hex, same algorithm as the SDK's `createTraceId`); the `LLMClient` sends that id
> in `X-Langfuse-Trace-Id`, along with `X-Hx-Run-Id`/`X-Hx-Agent`/`X-Hx-Iteration`,
> so the shim lands in the same trace. Since the root has a synthetic parent, the
> trace's name and I/O are written explicitly (`langfuse.trace.name`, `setTraceIO`).
> Validated against a local Langfuse 4.36.
>
> **Correlation by session.** The id sent to the shim is the one of the trace in which hx
> records the call: in runs (`run_start`/`agentic_run_start`),
> `langfuseTraceId(runId)`; in interactive sessions, `langfuseTraceId(sessionId)`
> for any session (the 1st uses `sessionId = runId`, the following ones `runId#n`).
> `openSession` passes the `sessionId` to the `AgentLoop`, which puts it in the optional field
> `TraceContext.sessionId`. `X-Hx-Run-Id` keeps the raw runId; in a session
> `X-Hx-Session-Id` is sent too.

> **Amendment (2026-10-03) — cost = API equivalent (SPEC-0013 D1, Q06).**
> Operator decision: the `usd` recorded in `llm_call`, in `report.spend` and
> exported to Langfuse is the **API equivalent** — the public per-token price,
> even when the call goes out from a subscription via CLIProxy. It is not an invoice; it is the
> common yardstick to compare runs, models and the effect of the cache. The price
> table is a dated catalog in `src/kernel/models.ts` (`PRICE_CATALOG_DATE`,
> input/output/cache per 1M tokens); the config's `[prices]` overrides it per
> model. `prompt_tokens_details.cached_tokens` is read (streaming and non-
> streaming) and charged at the cache price. A model without a price **never** becomes
> a silent cost of 0: the `LLMClient` emits `cost_unknown` once per model and
> `Usage.costKnown = false`, which makes `spend.usdKnown = false`; `hx doctor` lists
> the configured models without a price. With the catalog, `max_usd` fires again.

> **Amendment (2026-10-03) — which field carries what (SPEC-0013 Q06, closing).**
> `usd` measures what hx counts per token in the `LLMClient`; `claude -p` on a
> subscription only returns an estimate (`total_cost_usd`). Before, `hx stats` and
> `hx eval` read `usdEquivalent`, which only received that estimate — in a
> `model` run (`usd: 0.084`) the report came out with `usdEquivalent: 0`. Stable
> contract of `report.json`/`state.json` → `spend`:
>
> | Field | Meaning | In `maxUsd`? |
> |---|---|---|
> | `usd` | API equivalent measured per token (input, output, cache read and created); includes the `claude -p` driven by `ApiClaudeRunner` | **yes** |
> | `usdSubscription` | estimate from `claude -p` on a subscription | no |
> | `usdEquivalent` | `usd + usdSubscription` — the cost to report and compare (`hx stats`, `hx eval`) | no (derived) |
> | `usdKnown` | `false` if some model had no price: `usd`/`usdEquivalent` are a **floor** | n/a |
>
> `maxUsd` keeps measuring only `usd`: it is a safety net against runaway spending
> on the calls hx measures per token; the subscription estimate is the client's,
> it is not an invoice, and the quota already has its own ceiling (`maxSubscriptionCalls`). Cache:
> `cached_tokens` charges `cachedInput` and `cache_creation_input_tokens` (when the
> gateway passes it through) charges `cacheCreationInput`; without their own price, both charge
> as input. The catalog includes cache creation (1.25x the input) only for the
> Anthropic models. `hx stats` reads reports older than this amendment (without
> `usdSubscription`) by summing `usd + usdEquivalent` legacy. The warning for a model without
> a price (`cost_unknown`, `usdKnown: false`, `hx doctor`) does not change.

## Consequences

**Easy:** turning it on/off is one line of config; a second exporter (Phoenix,
OTel) is another subscriber, same contract; the core keeps running `pytest`
offline without the SDK.

**Hard:** the event→SDK mapping of Langfuse (`trace`/`generation`) follows the
v2 API and was never tested against a real server in this environment — only with an injected fake
client. Validate manually before trusting it. If Langfuse bumps the major version
and breaks the API, the `langfuse>=2,<4` pin holds, but the update is manual.
