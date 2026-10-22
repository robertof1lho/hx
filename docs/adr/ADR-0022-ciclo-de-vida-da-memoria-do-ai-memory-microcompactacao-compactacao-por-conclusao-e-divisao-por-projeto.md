# ADR-0022: Lifecycle of ai-memory's memory: microcompaction, compaction on completion and per-project split

- **Status:** accepted (amended on 2026-10-05: delete history only with the operator's consent; amended on 2026-10-19: the operator's notebook and `hx memory status`/`manutencao`)
- **Date:** 2026-10-05
- **Related:** ADR-0007, ADR-0011, ADR-0021

## Context

ADR-0021 separated the layers (the wiki in `docs/` is the authority; ai-memory keeps the episodic part and
the handoffs). It did not say how ai-memory **stops growing**. Measurement on the operator's notebook on
2026-10-05 (ai-memory 2.4.0, direct reading of the database in read-only mode):

- The database is ~110 MB, and **~85% is raw observation**: 67 thousand rows (62 MB) plus 18 MB of search
  index. The 172 pages, which are the distilled knowledge, take up 2.2 MB.
- 91% of the observations come from the `pre-tool-use` and `post-tool-use` hooks (one row per tool of
  each session); the body of the `post-tool-use` ones alone adds up to 33.5 MB. Pace: ~2,500 rows/day, peaks of 13 thousand.
- `observation_retention_days = 0`: the raw data is **never** deleted. 48% of it belongs to sessions
  consolidated more than 14 days ago, that is, already redundant with the summary page.
- Unhealthy per-project split: the largest "project" (15 thousand observations) is the workspace's root folder,
  which mixes sessions from several repositories; `hx` appears scattered across 22 directories (worktrees).
- Tasks that do not close: each ended session opens a handoff; 34 open and 31 expired, 37
  older than 7 days.
- Incident of 2026-09-25: the database's single writer saturated with the flood of hooks (82 responses
  dropped), and the service consumed 2.4 cores for 2h24, peaking at 1.5 GB of RAM and **1.8 GB of swap**:
  `MemoryHigh` pushes to swap instead of containing, and swap had no ceiling. On 2026-09-24, a
  second `serve` in the same directory made `systemd` restart the service 435 times in one day.

The Estante VM (954 MB of RAM) will run `hx`; if ai-memory goes along, the same growth
brings down the whole VM. The decision below applies to the VM and to any new installation.

## Decision

Memory follows the same principle as context compaction (ADR-0007): **the draft exists to
become a page**. When the task ends and the page exists, the raw data becomes **eligible** for
cleanup; actually removing it only happens with the operator's consent (item 2), never by age nor
on its own.

1. **Microcompaction at the source (continuous, no LLM).** On the VM the event producer is the
   `hx` exporter (`src/memory/exporter.ts`), not Claude Code's hooks: it sends only phase events
   (`phase_done`, `validation`, `review`, `run_end`), with `capture_tool_io = false` and `tool_call`
   excluded. The server has `hook_rate_per_sec` (flood brake) and `embedding_provider = "none"`
   (without the 87 MB model in memory; text and entity search keep working).
2. **Compaction on completion, delete only with consent.** When an `hx` task ends (the
   run's closing), the session is finalized (summary page, which exists even without an LLM), a
   **small record** of it remains (on the `hx` side, SPEC-0013 Q49) and its handoff is accepted or canceled,
   it does not stay open. Closing a handoff is changing state, not deleting. **No history is deleted without
   the operator's consent**: not by the installation, not by the timer, not by the server.
3. **Maintenance window (daily timer) that deletes nothing.** In order: `backup` (with rotation of the
   copies), a **report** of what a cleanup would remove, project by project (`forget-sweep --dry-run`),
   the per-project budget warning and `compact --confirm` (which deletes nothing) **only** when `status`
   reports reclaimable space above a limit. Actually cleaning is an explicit command
   (`ai-memory-limpar`): it lists what would go, makes a backup and only executes if the operator types `APAGAR`;
   without a terminal, it refuses. It runs the sweep with a temporary config (default decay and the grace period
   requested in the command), without touching the real config.
   The ai-memory server itself runs a scheduled *forget sweep* (seen in the log: "scheduled forget
   sweep completed"); so that it does not delete on its own, the real config uses `observation_retention_days = 0`,
   `cold_threshold = 0.0` (no page goes cold: the score is never negative) and
   `hard_delete_after_days = 36500`. TTLs written explicitly in a page (`expires_at`) remain
   in effect, because they are an explicit choice of whoever wrote them.
4. **Per-project split.** One project per repository, with an explicit `[memory].project` in `hx` and the
   `.ai-memory.toml` marker; `routing.mid_session = "sticky"` (the session does not split when the agent
   changes folders); no session at the workspace root. Maintenance measures the raw volume per project and
   warns when one exceeds its budget; `audit-contamination` (read-only) detects mixing.
5. **Service resource brakes.** `MemoryMax` with a low **`MemorySwapMax`** (what was missing in the
   incident), `CPUQuota`, priority below interactive use and a restart limit
   (`StartLimitBurst`). On the VM the sum of the ceilings of Estante, CLIProxy, ai-memory and `hx` (Q48) needs to
   fit in RAM.

## Alternatives considered

| Alternative | Why not |
|---|---|
| Automatic pruning after a grace period (original version of this ADR) | Superseded by the amendment: the operator requires consent to delete history. Growth is now contained at the source (microcompaction) and by explicit cleanup. |
| Expiration of everything by age | Would delete unfinished sessions and lose the input for consolidation. The operator explicitly rejected it. |
| Deleting directly in SQLite by our own rule ("completed session") | The database has FTS indexes and triggers; writing outside ai-memory risks corruption. It stays as a feature request to ai-memory. |
| `purge-session` on completion | Deletes the session **and the summary page**: loses exactly what we want to keep. |
| Keep Claude Code's tool hooks on the VM | On the VM there is no interactive Claude Code; the producer is `hx`, which already filters at the source. |
| Local embeddings on the VM | ~87 MB of resident model and inference CPU on a 954 MB VM; FTS and entities are enough for the VM's volume. |

## Consequences

- On the VM the database grows with the number of **pages and phase events**, not of tool calls;
  maintenance is deterministic and does not call an LLM.
- Without consent, nothing goes: the growth brake is microcompaction at the source. If the database
  grows anyway, the daily report shows how much a cleanup would free, and the decision is the
  operator's.
- Finding while validating on a copy of the real data: `forget-sweep` with a 3-day grace period reported
  **0 prunable observations** in the evaluated projects, even with consolidated sessions. The native pruning of
  raw data is more restrictive than the documentation suggests; do not count on it to free space without
  reading the report first.
- Does not exist in ai-memory today: pruning triggered directly by task completion and a per-project
  quota. Maintenance approximates both (daily report, explicit cleanup with consent and a budget warning).
- Triggers to revisit: the VM database passing 50 MB in a month; ai-memory gaining pruning per
  event or a per-project quota; or LLM consolidation being turned on (it changes what the page keeps and,
  therefore, how much of the raw data is still worth keeping).

## Amendment of 2026-10-19: the notebook, and maintenance in hx itself

Measurement on the operator's notebook (ai-memory 2.4.0, read-only): the database had grown to 179 MB
plus a 71 MB WAL, from 110 MB on 2026-10-05. It held 111,928 observations, and `post-tool-use` alone
was 48 thousand rows and 55 MB, 90% of the observation volume. The decision above had been applied
only on the VM. On the notebook the config still had `cold_threshold = 0.20` (the scheduled sweep
could evict pages without consent), `hard_delete_after_days = 180` and
`routing.mid_session = "follow-cwd"`. No maintenance timer existed there.

- **Source cut on a machine with interactive Claude Code:** drop only the ai-memory `PostToolUse`
  hook, which records each tool's full output. Keep `PreToolUse`, so a session still records which
  tools ran. The VM drops both, because it has no interactive Claude Code.
- **Maintenance moves into hx**, so it works on any machine and not only through the VM wizard's
  script:
  - `hx memory status` is read-only. It opens the database in read-only mode and reports size, WAL,
    volume per kind, age and project. It checks the config against this ADR and flags the
    `PostToolUse` hook in the Claude Code profiles.
  - `hx memory manutencao` makes a backup with rotation (`$HX_HOME/memory/backups`, keeping 7). It
    writes a `forget-sweep --dry-run` report (`$HX_HOME/memory/relatorios`) and runs
    `compact --confirm` only above 200 MB reclaimable. It goes through the ai-memory CLI and deletes
    no history.
  - `hx memory manutencao --instalar` writes the daily systemd user timer `hx-memoria.timer`.
- Deleting history is still only `hx memory prune --yes`.
- **Still open:**
  - Consented pruning that actually frees space. With `observation_retention_days = 0` the sweep
    prunes nothing, and on 2026-10-05 a temporary grace period still pruned 0. This needs a test on
    a backup before it is offered.
  - ai-memory's server-side "capture policy", which `status` reports as `dropped … (capture policy)`.
    It could replace the hook cut if it can drop or truncate `post-tool-use` bodies. Its config keys
    were not found in the 2.4.0 template.
