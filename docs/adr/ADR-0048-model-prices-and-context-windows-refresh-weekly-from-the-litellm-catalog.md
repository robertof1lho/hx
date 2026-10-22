# ADR-0048: Model prices and context windows refresh weekly from the LiteLLM catalog

- **Status:** accepted
- **Date:** 2026-10-21
- **Related:** ADR-0010, ADR-0011, ADR-0022, ADR-0030, SPEC-0013

## Context
hx reports the API-equivalent cost of every call (ADR-0011, amendment 2026-10-03). Until now the
price came from `[prices]` in the config or from `PRICE_CATALOG` in `src/kernel/models.ts`, a
table checked by hand. That table goes stale as providers change prices, and every new or renamed
proxy id (`gemini-3-flash`, `gpt-oss-120b-medium`, `gemini-3.1-pro-low`) showed `cost_unknown`
until someone edited the code or the config. The context meter had the same gap: `llm_call`
carried a `contextWindow` only for models declared in `[model_catalog]`.

LiteLLM publishes `model_prices_and_context_window.json` on GitHub (about 3 MB, about 4,200
entries, no key). Per entry it gives USD per token for input, output, cache read and cache write,
`max_input_tokens` and `litellm_provider`. Its keys do not always match the CLIProxy ids. Many keys
exist only under a provider prefix (`azure/`, `vertex_ai/`, `bedrock` and regional prefixes), and
the proxy appends an effort tag to some ids (`-medium`).

## Decision
`hx prices update` downloads the LiteLLM JSON, normalizes it to hx's `ModelPrice` units (USD per
1M tokens, so per-token × 10^6) and writes `$HX_HOME/pricing.json` atomically: a temporary file,
then a rename. The file holds `version`, `source`, `fetchedAt` and, per catalog key,
`{input, output, cachedInput?, cacheCreationInput?, contextWindow?, provider?}`. It keeps only
entries with numeric input and output prices. `hx prices update --instalar` writes the
`hx-precos.service` and `hx-precos.timer` systemd user units (`OnCalendar=weekly`,
`Persistent=true`), following the memory timer of ADR-0022. It does not enable them. `hx prices
status` lists every model the config uses with its source, the matched key, its price and its
window, or `sem preço`.

Rules:

- **Precedence for cost:** project `[prices]` > `pricing.json` > built-in `PRICE_CATALOG`. The
  orchestrator builds a price table for the models in use (roles, profiles, pools, fallback
  chains, catalog, panel, naming, and a model chosen later in the TUI). It gives that table to the
  `LLMClient`, which keeps its lookup unchanged.
- **Context window for the meter:** `[model_catalog].context_window` > the `contextWindow` from
  `pricing.json`. The same map reaches every `AgentLoop`, so `llm_call.contextWindow` is filled.
- **Matching a proxy id to a key** (`matchModel`, a pure function in `src/pricing/catalog.ts`),
  in this order:
  1. An explicit alias in `[prices.aliases] "<proxy id>" = "<catalog key>"` wins over every
     rule. An alias that names a missing key gives no price; hx does not guess.
  2. The exact key.
  3. A first-party key: `anthropic/`, `openai/`, `gemini/` or `vertex_ai/` with the maker's own
     `litellm_provider`.
  4. Rules 2 and 3 for the id with `-preview` appended.
  5. Rules 2 to 4 for the id without an effort suffix (`-low|-medium|-high|-minimal`).
  6. Any key `<provider>/<variant>` for the variants above, in the same order. The tie-break is
     deterministic: `azure/<id>` first (OpenAI list price on global Azure), then the key with
     the fewest `/` segments, which avoids the costlier regional `azure/us/…`, then alphabetical
     order.
- **A run never breaks on this:** a missing, unreadable, corrupt or wrong-version cache reads as
  `null`, and the next source applies silently. The download has a 60 s timeout. Any failure
  (network, HTTP error, non-JSON, a catalog with no prices, a write error) exits non-zero and
  leaves the previous file untouched.
- **Staleness is visible:** `hx doctor` warns, without failing, when `pricing.json` is absent or
  older than 14 days, so that two weekly runs were missed (`rode hx prices update`).

## Alternatives considered
| Alternative | Why not |
|---|---|
| Keep only the hand-checked `PRICE_CATALOG` | It goes stale, and every new proxy id costs a code change. |
| Query the provider pricing pages | No stable machine-readable format, and the pages differ per provider. |
| OpenRouter `/models` prices | It covers OpenRouter's resale price, not the first-party list price that ADR-0011 measures. |
| Fetch on every run | It adds network and latency to the critical path, and a run would depend on GitHub being up. |
| Fuzzy or lowest-price matching across providers | It is not predictable. The documented order plus explicit aliases is auditable in `hx prices status`. |

## Consequences
- New and renamed models get a price and a window without a release. The built-in table stays
  as the offline floor. `gpt-5.6-terra` now costs 2/12 (catalog) instead of 2.5/20 (built-in).
- The cost depends on a third-party file. A wrong upstream entry is fixed locally with `[prices]`
  or `[prices.aliases]`, never by editing the cache.
- Proxy ids without a catalog entry (`gemini-pro-agent`) remain `sem preço` until an alias is
  declared.
- Revisit if LiteLLM changes the file's format or location, or if the matching rules give a wrong
  key for a model in real use (the `hx prices status` output is the check).
