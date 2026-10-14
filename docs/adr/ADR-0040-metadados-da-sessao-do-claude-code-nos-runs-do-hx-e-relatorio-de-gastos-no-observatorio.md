# ADR-0040: Claude Code session metadata in hx runs and a spending report in the observatório

- **Status:** proposed
- **Date:** 2026-10-09
- **Related:** ADR-0025 (MCP as the control plane), ADR-0037 (onboarding and handover to Claude Code), ADR-0039 (observatório in the hx repository)

## Context
Claude Code (CC) orchestrates hx through the MCP tools (`hx_start`, `hx_wait`…), but a run did not
know which CC session it came from, nor how much the session spent while it ran. The real cost of
a delivery is CC's plus that of hx's runs (hx pays for the proxy separately; CC's cost does not
include it). The stdio MCP server does not receive the session id (only `CLAUDE_PROJECT_DIR`), and the format
of the JSONL transcript is internal and unstable. What sees the session are the **statusline** (JSON with
`session_id`, model, effort, `cost.*`, `context_window.*`, `prompt_cache.*`, `permission_mode`,
`rate_limits.*`, on every event and every `refreshInterval`) and the **hooks** (`session_id`,
`permission_mode`, effort; `PostToolUse` with `tool_name`, `tool_input`, `tool_use_id` and the
result). The operator already has a user statusline that must not be touched.

## Decision
hx records a snapshot of the CC session through the statusline and links each run to the session through the
`PostToolUse` hook; the observatório adds up both ends in a spending report with a summary by a
cheap model that only receives aggregated numbers.

- **Snapshot (`hx cc statusline`).** Reads the statusline JSON and writes, atomically,
  `$HX_HOME/cc-sessions/<sessionId>.json` (`v: 1`): name, `transcriptPath` (only the path), cwd,
  `projectDir`, version, model, effort, thinking, permission mode, `cost` (US$, total and
  API duration, lines), `tokens` (totals, current usage, cache), `prompt_cache` and `rate_limits` scalars,
  `firstSeenAt`/`lastSeenAt`/`updatedAt`, `startedAt`/`endedAt`/`endReason` and a cost and
  token series (a new point only when they change; ceiling of 200). Then it calls the **user's** statusline
  (`statusLine.command` from `~/.claude/settings.json`, never the project's, and never one that belongs to
  hx: recursion) with the same stdin and returns the output without changing anything; without it, a short line
  (`hx · modelo · effort · US$`). It never throws and never prints an error in the statusline.
- **Linking (`hx cc hook`).** `SessionStart`/`SessionEnd` update the snapshot (start, end,
  reason, model, effort). On the `PostToolUse` of `mcp__<servidor>__hx_start` or `…__hx__<workflow>`,
  the run comes from the tool's result (`runId`/`runDir`, also inside MCP's `content[].text`);
  `ok: false` does not link. It writes `<runDir>/cc-session.json` (`sessionId`, `toolUseId`,
  `linkedAt`, `atLink` = the snapshot at that instant) and appends a `cc_session` line to the
  central registry (`readRunIndex` gains `ccSessionId`; whoever does not know the event ignores it). It always
  exits 0.
- **Before and after.** At the end of the run, the run itself writes `atEnd` (the session snapshot at that
  moment) to `cc-session.json`. Whoever reads the run builds the `ccSession` block (`atLink`, `atEnd`,
  `deltaUsd` = CC's cost during the run, `live` while running; without a written `atEnd`, the end comes from the
  series by the mtime of `report.json`). It appears in MCP's `hx_status`, `hx_report` and `hx_inspect`
  and in the run detail of the observatório's API. A missing or broken file: no block, it never
  fails.
- **Installation.** `hx onboard --handoff` and `hx cc install [--root]` merge into the project's
  `.claude/settings.json` the `statusLine` (`<hx absoluto> cc statusline`, with the user's
  `refreshInterval` or 5) and the `SessionStart`, `SessionEnd` and `PostToolUse` hooks
  (matcher `mcp__hx__.*`) → `<hx absoluto> cc hook`. Old hx hooks are replaced, those of other
  owners stay; unreadable JSON stays intact. The user's settings are only read.
- **Observatório.** `GET /api/cc-sessions[/<id>]` lists the sessions with model, effort, cost,
  duration, tokens, lines, the linked hx runs (with the cost of each one and CC's during it) and the
  CC + hx total; the TUI shows this on the `C` screen and in a "Sessão do Claude Code" box in the run
  detail. The active-sessions hub now uses the same dynamic project list as the API
  (configured + discovered in the central registry), recomputed on each collection.
- **Spending.** `GET /api/gastos?period=today|24h|7d|all` computes from the data: total (CC + hx), delta
  since the previous change (state in `$HX_HOME/observatorio/gastos-estado.json`), CC block
  (sessions, models, efforts, API time), hx block (runs by outcome, paused ones included),
  table per model (US$, tokens, cache, hourly series; CC goes in as one row per session model,
  labeled, because there are no per-model tokens without OpenTelemetry), the 3 most expensive runs and the
  waste (cost of the runs that ended without `completed`).
- **Summary.** `GET|POST /api/gastos/resumo` calls a cheap model (`claude-haiku-4-5-20251001`
  by default, reserves from hx's `[fallback_models]`; `[gastos]` in `observatorio.toml`) through hx's proxy
  (`[llm]` of `.hx/config.toml`, key only from the `api_key_env` variable). The model receives only
  aggregated numbers, short run ids, outcomes, project names and the texts of the previous
  summaries; it answers `{resumo, sugestoes: [{texto, porque}]}` in pt-BR (≤ 3 sentences, ≤ 3
  suggestions, each `porque` citing the number), validated, with a second attempt and truncation when
  it goes over the limit. Append-only history in `$HX_HOME/observatorio/resumos.jsonl`; the new summary
  receives the previous one and the delta of the totals; the last 3 go in full and the older ones become a
  "memory" (≤ 80 words) made from the previous memory plus the ones leaving the window. A budget
  (~3 thousand tokens, chars/4) cuts, in this order: old literal summary → memory, models beyond the 5
  largest, hourly series, and records the cuts. The same hash of the data returns the stored one without calling
  the model (unless `force`); the automatic GET only redoes it when the total has moved more than `limiar_usd`
  (US$ 1). A failure (no quota, invalid JSON, proxy down) returns the numbers with `resumo: null` and the
  reason. The TUI (`g`) shows everything, with the clickable `[ ✦ Gerar resumo ]` button (mouse turned on in
  Bubble Tea), `r`/`R`, `←/→` for the period, `h` for the history and Enter on an expensive run.

## Alternatives considered
| Alternative | Why not |
|---|---|
| Read CC's JSONL transcript | Internal and unstable format; brings conversation content, which must not leave the session. |
| Pass the session id to the MCP server | CC does not send the id to stdio servers; only `CLAUDE_PROJECT_DIR`. |
| CC's per-model tokens via OpenTelemetry (`claude_code.token.usage`, `cost.usage`) | Requires turning on and receiving OTel; it stays as a future source. For now CC goes in as one row per session model, labeled. |
| Write hx's statusline into the user's settings | The operator has their own and it must not change; the project's calls the user's and passes the output through. |
| Send the whole report to the summary model | It would carry task names and paths; only aggregated numbers and short ids leave the machine. |
| Always summarize from scratch | Loses the evolution ("waste dropped from… to…"); with compacted memory the context stays limited and incremental. |

## Consequences
The operator sees on one screen how much each CC session spent added to the hx runs it started, and
how much CC cost during each run. A project without `hx cc install` (or without `hx onboard
--handoff` after this change) links nothing: the list stays empty and the run without a block. The snapshot
depends on the statusline running: with CC closed, the end of the run uses the last point of the series. Running the
user's statusline inside hx's adds one process per update. The summary costs one cheap call
per request and only uses the local proxy's network. Revisit when CC passes the session id to MCP,
when CC's OTel is turned on (per-model tokens) or if CC's statusline changes format.

## Amendment of 2026-10-09: per-model tokens via OpenTelemetry and the delta reference
Claude Code's OpenTelemetry, which the alternatives table left as a future source, comes in as an
optional source; the decision above remains valid without it.

- **Names checked** on code.claude.com (monitoring-usage): metrics `claude_code.token.usage`
  (attribute `type` = `input`|`output`|`cacheRead`|`cacheCreation`) and `claude_code.cost.usage`, both
  with `session.id`, `model`, `query_source`, `effort`; event `claude_code.api_request`
  (`event.name` = `api_request`, `cost_usd`, `input_tokens`, `output_tokens`, `cache_read_tokens`,
  `cache_creation_tokens`, `model`, `query_source`, `effort`, `session.id`). Differences from what was
  assumed: the metrics' `query_source` is `main`|`subagent`|`auxiliary`, but the event's is free-form
  (`repl_main_thread`, `compact`, the subagent's name) and the receiver normalizes it; the exporter's default
  temporality is **delta** (cumulative only through `OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE`),
  and the default intervals are 60 s (metrics) and 5 s (events).
- **Receiver.** The observatório's API also starts a dependency-free OTLP/HTTP-JSON receiver
  (`POST /v1/metrics` and `/v1/logs`) on `127.0.0.1:4318` (`[otel] port`): it refuses anything that is not loopback,
  a body larger than 1 MB (also after gunzip) and a type that is not JSON; it responds `{}`. It writes
  `$HX_HOME/cc-otel/<sessionId>.json` atomically: counters per model, `query_source` and
  effort (ceiling of 200 rows per session), plus the last cumulative value per series so that only the
  increment is added (a restarted series or a smaller value adds again). Only an allowlist of attributes
  is read; prompt, tool content, e-mail and account ids never reach the disk. The
  `api_request` events go into separate counters and only count when the metrics did not arrive (without adding
  twice).
- **Use.** `cc-sessions` and `gastos` use OTel per session when it exists (`fonte: "otel"`: tokens,
  cache hit rate, main × subagents × auxiliaries split) and the statusline otherwise
  (`fonte: "statusline"`, one row with the session's model). CC's dollar total remains that of
  the statusline; in a partial window the OTel shares follow the fraction of the session's cost.
- **Opt-in installation.** `hx cc install --otel [--otel-port N]` merges into the `env` of the project's
  `.claude/settings.json` (never the user's) `CLAUDE_CODE_ENABLE_TELEMETRY=1`,
  `otlp` exporters, `http/json` protocol, endpoint `http://127.0.0.1:<porta>`, no headers,
  metrics every 10 s. Without the option nothing changes. It needs the observatório running.
- **Delta reference.** `GET /api/gastos?since=change|period|yesterday|visit`: last change of the
  total (the previous behavior, default), start of the period, yesterday 00:00 (local time) or the last
  visit, whose per-period total the TUI writes on exit (`POST /api/gastos/visita` →
  `$HX_HOME/observatorio/ultima-visita.json`). In the TUI `b` toggles it and the header shows the active one.
