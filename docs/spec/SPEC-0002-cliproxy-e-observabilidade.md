# SPEC-0002 — CLIProxy in place of litellm, and observability via Langfuse

- **Status:** implemented (merge `faa50da`) and validated against a real model on 2026-08-31.
- **Date:** 2026-08-31
- **Post-validation amendments:** the `reviewer` did **not** stay on `claude -p` — it moved to
  `runtime: model` with Claude via CLIProxy (see ADR-0013). And `max_subscription_calls`
  was recalibrated from `3` to the scale of `max_llm_calls` (counting per completion,
  not per agent invocation, made `3` unworkable). The mentions below of "reviewer intact on
  `claude -p`" and of the "stingy" ceiling are superseded by ADR-0013.
- **Scope:** swap the model access layer (`kernel/llm.py`) from `litellm` to an HTTP client
  talking to the local [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI); add
  estimated cost + soft warnings to the budget; add an optional Langfuse exporter coupled
  to the `EventLog`. It does not change the contract of the `AgentLoop`, the orchestrator,
  the hooks or compaction — `loop.py` gains ~8 additive lines that can be switched off
  (budget warning, quota counting), without altering any existing test assertion.

---

## 1. Goal

Today the core depends on `litellm` to talk to any provider. CLIProxy solves the same
problem (multi-provider routing, translation into the OpenAI dialect) **outside the Python
process**, and also exposes the Claude subscription, the ChatGPT subscription and Gemini
through a single port (`localhost:8317`), with no API key per provider. Switching to it:

- removes the only non-stdlib dependency of the core (`AGENTS.md`: "no new dependencies
  without an ADR");
- unifies subscription and open-weights into a single code path (`runtime = "model"`);
- moves the dollar cost math to where it is better maintained (Langfuse has a price table
  per model and derives cost from `model + tokens`).

The `reviewer` **stays** on `claude -p` (`runtime = "claude_agent"`, ADR-0004): the proxy
gives Claude-as-completion, but `claude -p` gives Claude-as-agent, with Claude Code's tools
and compaction. For reviewing, the latter wins.

### Acceptance criteria (verifiable)

| # | Criterion | How to verify |
|---|---|---|
| B1 | No `import litellm` in the repository | `grep -r "litellm" harness/ pyproject.toml` empty |
| B2 | `LLMClient.complete()` keeps its signature; `LLMReply` only gains a field with a default | existing tests of `loop.py`/`compaction.py` pass without changing assertions |
| B3 | The core runs offline, without network and without a key | `pytest` green with `[observability].enabled = false` (default) |
| B4 | Tool calling survives the swap | `test_llm_http.py` with a fake HTTP server returns well-formed `tool_calls` |
| B5 | Estimated cost appears in `report.json` even with the proxy returning cost 0 | `spend.usd > 0` when `[prices]` covers the model; `== 0` when it does not |
| B6 | A soft warning is emitted without stopping the run | `test_budget.py`: `budget_warning` in the `EventLog`, run continues |
| B7 | Quota is counted per provider | `test_quota.py`: exceeding `codex` does not block `claude` |
| B8 | The Langfuse exporter only imports the SDK when switched on | `test_observability.py`: `enabled = false` does not import `langfuse` |
| B9 | `hx doctor` shows the new wiring (base_url, quota providers, observability) | inspection of the output |

### Out of scope (on purpose)

- **The 6 test failures on Windows** (`test_gates.py`, `test_search.py`) — POSIX shell
  assumed in `gates.py`/`search.py`. A pre-existing problem, its own spec.
- **Gemini OAuth** — CLIProxy v7.2.146 has no `-gemini-login`; it comes later via
  `-antigravity-login` or an AI Studio key. The quota wiring already covers `gemini`.
- **Streaming** — today's `LLMClient` does not stream; the new one does not either.
- **Langfuse hosted by us** (Langfuse's `docker compose`) — an operations decision, not a
  code one. The spec delivers the exporter; bringing up Langfuse is the operator's job.
- **Complete price table** — `[prices]` is partial on purpose: only the 2-4 models the user
  actually uses. A model without an entry → estimated cost 0, tokens counted.

---

## 2. Structural decisions

**D1 — CLIProxy is external infrastructure, not a dependency.** The harness talks HTTP to
it through `urllib.request` (stdlib). If the proxy is down, `LLMClient.complete()` raises a
clear connection error — the same treatment as any network failure.

**D2 — `LLMClient` is the only boundary that changes.** The signature of `complete()`,
`LLMReply` and `Usage` remain identical. `loop.py`, `compaction.py`, `machine.py`, the
hooks: none of them is touched. This is what makes the swap a single file.

**D3 — Estimated cost is the responsibility of `LLMClient`, not of `Spend`.** The proxy does
not return cost. `LLMClient` knows the `model` and receives the `[prices]` table; it computes
`cost_usd = (in·p_in + out·p_out) / 1e6` and returns it in `Usage.cost_usd` **exactly as
litellm used to**. `Spend` accumulates without knowing the source changed.
`[budget].max_usd` remains a hard backstop ceiling.

**D4 — Official cost lives in Langfuse; the Budget only warns.** `report.json` and
`max_usd` use the *estimate* from D3. The number that counts for historical analysis is
Langfuse's (price table maintained upstream). The Budget gains **soft** thresholds
(`warn_tokens`, `warn_usd`) that emit an event and carry on — they do not stop.

**D5 — Quota is per provider.** `Spend.subscription_calls` and `Budget.max_subscription_calls`
stop being `int` and become `dict[str, int]`. A model's provider is resolved by a glob on
the id (`[quota]` in `config.toml`), without an extra call to the proxy.

**D6 — The Langfuse exporter is a subscriber of the `EventLog`.** `EventLog.emit()` gains an
optional list of callbacks; the exporter is registered only when `[observability].enabled`.
The `langfuse` SDK is in `optional-dependencies`, imported inside the exporter's `__init__`.

---

## 3. What changes, per file

| File | Change | Risk |
|---|---|---|
| `harness/kernel/llm.py` | Rewritten: `urllib.request` in place of `litellm`. New `prices` field in `__init__`. Local `cost_usd` computation. New `provider` field in `LLMReply`. | medium — it is the heart of the swap |
| `harness/kernel/budget.py` | `subscription_calls` and `max_subscription_calls` become `dict[str,int]`. New `Spend.bump_subscription(provider)`. `check()` iterates providers. `Budget.child()` slices the dict. New `warn_tokens`/`warn_usd`. `Spend.warnings(b)`. | medium — `frozen=True` + dict requires `field(default_factory=...)` |
| `harness/kernel/loop.py` | After `add_llm`: if `reply.provider`, `spend.bump_subscription(reply.provider)`; checks `spend.warnings(budget)` and emits `budget_warning` once per threshold. | low — 8 lines |
| `harness/kernel/runners.py` | `ClaudeAgentRunner`: `subscription_calls` becomes `subscription_calls["claude"]`; `bump("subscription_calls")` becomes `bump_subscription("claude")`. `ApiClaudeRunner`: same in the -1 adjustment. | low |
| `harness/kernel/events.py` | `EventLog.__init__` gains `subscribers: list[Callable] | None`. `emit()` calls each one with the `rec` after writing to the JSONL. A subscriber's exception is caught and written straight to `stderr` — **never re-emitted as an event** (avoids recursion in `emit`). | low |
| `harness/kernel/quota.py` | **New.** `provider_for(model, quota_map) -> str | None` via `fnmatch`, testing the keys in file order (`tomllib` preserves insertion order); first match wins. ~12 lines. | low |
| `harness/observability/__init__.py` | **New.** Empty or re-export. | — |
| `harness/observability/langfuse.py` | **New.** `LangfuseExporter(cfg)` — `import langfuse` inside `__init__`. Maps `llm_call` → generation; `run_start`/`run_end` → trace. | low — isolated |
| `harness/config.py` | Reads `[llm]`, `[prices]`, `[quota]`, `[observability]`. `[budget].max_subscription_calls` now accepts an inline table. | low |
| `harness/orchestrator/machine.py` | Builds `LLMClient` with `base_url`/`api_key`/`prices` from the config. Registers `LangfuseExporter` as a subscriber of the `EventLog` if `[observability].enabled`. Passes `quota_map` to `LLMClient`. | low |
| `harness/cli.py` | `hx doctor` prints `base_url`, the resolved quota map, `observability`, and does a `GET {base_url}/models` with a short timeout — warns if the proxy does not respond (does not fail). | low |
| `config.toml` | New sections (see §5). `[models]` points at proxy ids. | — |
| `pyproject.toml` | Removes `litellm` from `dependencies`. Adds `observability = ["langfuse>=2"]` to `optional-dependencies`. | — |
| `AGENTS.md` (until 2026-10-06 in .ai/) | "depends only on stdlib + litellm" → "depends only on stdlib". | — |

---

## 4. Contract of the new `LLMClient`

```python
class LLMClient:
    def __init__(self, base_url: str, api_key: str, default_model: str,
                 prices: dict[str, dict[str, float]] | None = None,
                 quota_map: dict[str, str] | None = None,
                 temperature: float = 0.0, timeout: int = 180): ...

    def complete(self, messages: list[dict], tools: list[dict] | None = None,
                 model: str | None = None) -> LLMReply: ...
```

- **Request:** `POST {base_url}/chat/completions`, header
  `Authorization: Bearer {api_key}`, body `{model, messages, tools, temperature}`.
  `tools` omitted when empty (the proxy rejects `tools: []` on some upstreams).
- **Expected response** (verified in the spike, 2026-08-31 with `gpt-5.5`):
  `choices[0].message.tool_calls[*].{id, function.name, function.arguments}`,
  `choices[0].finish_reason`, `usage.{prompt_tokens, completion_tokens}`.
  Extra fields (`reasoning_content`, `native_finish_reason`) are ignored.
- **`LLMReply`** gains `provider: str | None` — the result of
  `quota.provider_for(model, quota_map)`. `None` = does not count as quota (e.g. open-weight
  via `openai-compatibility` in the proxy).
- **`Usage.cost_usd`** = `(prompt_tokens·p_in + completion_tokens·p_out) / 1_000_000`,
  with `p_in`/`p_out` from `prices[model]`. `model` missing from the table → `0.0`.
- **Connection error / HTTP != 2xx:** raises `LLMError(str)` with a truncated body. The
  `AgentLoop` already treats an exception from `complete()` as the end of an iteration with a `reason`.
- **No `litellm.completion_cost`, no `resp.choices[0].message` (object):** everything is a
  `dict` from `json.loads`.

---

## 5. Budget and `config.toml`

### 5.1 New sections

```toml
[llm]
base_url    = "http://127.0.0.1:8317/v1"
api_key_env = "HX_PROXY_KEY"          # a chave é lida do ambiente, nunca commitada

[models]
main   = "gpt-5.5"
strong = "gpt-5.6-terra"
reviewer = ""                          # reviewer usa claude -p, não [models]

# Estimativa de custo em runtime. Langfuse é a fonte oficial; isto alimenta só os
# avisos e o max_usd de backstop. US$ por 1.000.000 de tokens. Parcial de propósito.
[prices]
"gpt-5.5"       = { input = 1.25, output = 10.0 }
"gpt-5.6-terra" = { input = 2.50, output = 20.0 }

# Qual cota de assinatura cada modelo consome. Glob no id do modelo (fnmatch).
# Primeiro match vence. Sem match → a chamada não conta contra nenhuma cota.
[quota]
"gpt-*"    = "codex"
"claude-*" = "claude"
"gemini-*" = "gemini"

# Exportador de observabilidade. Desligado por padrão — o núcleo roda offline.
[observability]
enabled  = false
provider = "langfuse"
host_env = "LANGFUSE_HOST"            # ex.: http://localhost:3000
public_key_env = "LANGFUSE_PUBLIC_KEY"
secret_key_env = "LANGFUSE_SECRET_KEY"
```

### 5.2 `[budget]` — quota becomes a table, new warnings

```toml
[budget]
max_usd    = 0.50                      # backstop rígido, sobre a estimativa de [prices]
max_tokens = 250000                    # teto rígido real do caminho do proxy
warn_usd    = 0.30                     # aviso suave: emite budget_warning e segue
warn_tokens = 180000                   # idem
max_subscription_calls = { codex = 3, claude = 3, gemini = 3 }
```

- `warn_*` = 0 or absent → warning switched off.
- `max_subscription_calls` as an `int` (old format) is still accepted: `Config.load`
  converts it to `{"_default": N}` and `check()` compares any provider against
  `_default` when there is no specific key. Keeps compatibility for those who have not migrated.

### 5.3 `Spend.check()` — new quota loop

```python
for provider, used in self.subscription_calls.items():
    cap = b.max_subscription_calls.get(provider, b.max_subscription_calls.get("_default"))
    if cap is not None and used >= cap:
        raise BudgetExceeded(f"max_subscription_calls[{provider}]", used, cap)
```

### 5.4 `Budget.child()` — slices the dict

```python
max_subscription_calls={k: max(1, v // 2) for k, v in self.max_subscription_calls.items()}
```

---

## 6. Langfuse exporter

`harness/observability/langfuse.py`:

```python
class LangfuseExporter:
    def __init__(self, cfg):
        from langfuse import Langfuse            # só aqui — B8
        self._lf = Langfuse(host=..., public_key=..., secret_key=...)
        self._traces = {}                        # run_id -> trace

    def __call__(self, rec: dict) -> None:       # assinante do EventLog
        kind = rec["kind"]
        if kind == "run_start":  ...             # abre trace
        elif kind == "llm_call": ...             # generation: model, usage; Langfuse deriva custo
        elif kind == "run_end":  ...             # fecha trace com o spend
```

- Registered in `Orchestrator.__init__` when `cfg.observability["enabled"]`:
  `self.log = EventLog(self.run_dir, subscribers=[LangfuseExporter(cfg)])`.
- Exporter failure (Langfuse down, wrong key) → `EventLog.emit` catches the exception,
  writes a line to `stderr` and carries on. It does **not** re-emit an event (recursion) and
  does **not** interrupt the run. Observability never brings down work.
- `pyproject.toml`: `observability = ["langfuse>=2"]` in `optional-dependencies`.
  Installation: `pip install -e ".[dev,observability]"`.

---

## 7. ADRs to create as part of this spec

- **ADR-0010 — CLIProxy replaces litellm.** An explicit amendment to ADR-0004: the row of
  the alternatives table that rejected "OAuth token to feed the loop" with *"not a supported
  path"* is revised — CLIProxy is that path, packaged and maintained by third parties, and
  the decision was made with the risk (ToS, OAuth fragility) on the table. It also documents
  the quota-vs-dollar blurring: with ChatGPT/Gemini/Claude behind the proxy, almost every
  path consumes quota, not dollars — hence the per-provider quota of D5.
- **ADR-0011 — Observability via self-hosted Langfuse.** Closes the "Langfuse/Phoenix" gap
  in [Gaps and triggers](../concepts/lacunas-e-gatilhos.md). It records: the exporter is a
  plugin of the `EventLog`, never a dependency of the core; official cost comes out of the
  harness; data stays on the operator's machine (self-hosted), not in a SaaS — that is why
  Langfuse won over LangSmith.

---

## 8. Known risks

| Risk | Mitigation in this spec | Future mitigation |
|---|---|---|
| Proxy down stalls every run | clear `LLMError`; `hx doctor` pings `/v1/models` and warns | proxy supervisor (systemd/nssm) outside the harness |
| The proxy's OpenAI translation diverges for a specific upstream | `test_llm_http.py` with a fake server pins the contract the harness expects; the spike validated `gpt-5.5` | test matrix per provider when a second one comes in |
| Outdated `[prices]` → the backstop `max_usd` lies | it is a backstop, not governance; Langfuse has the right number; `warn_usd` gives slack before the ceiling | detect window/price via the proxy's API if it starts exposing it |
| The proxy's OAuth breaks in an OpenAI/Anthropic update | risk accepted in ADR-0010; `runtime: claude_api` remains plan B for Claude | — |
| Per-provider quota becomes one more config to keep wrong | the old `int` format is still accepted (`_default`); `hx doctor` shows the resolved map | — |
| Langfuse exporter leaks a credential into a log | keys read from env, never from `config.toml`; the exporter never logs the payload, only metadata | — |

---

## 9. Triggers for later (do not build now)

| Build | Only when |
|---|---|
| Gemini OAuth in the proxy | the CLIProxy version gains `-gemini-login`, or the AI Studio free tier is not enough |
| Aggregate quota → detailed per window (5h/weekly) | a real run hits the quota and the call counter does not explain why |
| Second observability backend (Phoenix, OTel) | the Langfuse exporter cannot handle an analysis case |
| Translation test matrix per provider | a second provider comes in through the proxy and diverges from the `gpt-5.5` contract |
| Langfuse `docker compose` versioned in the repo | manual Langfuse setup becomes recurring friction |
