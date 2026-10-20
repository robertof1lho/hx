---
title: Current state of hx
type: concept
status: current
updated: 2026-10-14
confidence: high
summary: What hx does today (main @ 88ef982, release v0.2.0 and the open items of 2026-10-12), each capability with the SPEC-0013 item, the ADR, the file or the test that backs it.
sources: docs/adr/ADR-0042-esforco-de-raciocinio-por-modelo-model-effort-e-effort-no-llm-call.md, docs/adr/ADR-0039-observatorio-vive-no-repositorio-do-hx-pausar-continuar-e-apagar-runs.md, docs/spec/SPEC-0013-veracidade-medicao-e-robustez.md, docs/adr/ADR-0026-piso-embutido-de-perfis-e-skills-e-padrao-de-repositorio-do-hx-init.md, docs/adr/ADR-0009-abstracao-de-operacoes.md, docs/adr/ADR-0016-workers-com-capacidades-declarativas.md, docs/adr/ADR-0024-modo-de-permissao-auto-agentes-decidem-dentro-do-jail-e-de-um-piso-deterministico.md, docs/adr/ADR-0025-mcp-do-hx-como-plano-de-controle-assincrono-fora-do-jail.md, docs/adr/ADR-0018-hx-como-executavel-portatil.md, .hx/config.toml, src/config/index.ts, src/operations/jail.ts, src/kernel/llm.ts, .ai/agents/reviewer.md, .hx/workers.toml
---

# Current state of hx

Base: `main` @ `88ef982`, checked on 2026-10-12: the `v0.2.0` release (`07e4c2c`) plus the merge of
that day's open items. What came before (`bb65272`, Q60; `093019a`, Q61/Q62) still holds. Each bullet cites the
SPEC-0013 item and where to check it. What changes after this goes here, not in a separate
file; the chronology is in [History of hx](historia-do-hx.md).

To check for yourself: `bun run check` (tests, `tsc`, biome, `wiki lint`) and
`bun --env-file=.env run src/cli.ts doctor` (wiring, backend/ai-jail, workers, skills,
ai-memory, ping to CLIProxy). The number of tests is deliberately not recorded here:
it goes stale with every merge.

## Sandbox, network and time

- **`jail` is the default backend, failing closed** (Q31, addendum to ADR-0009). Without
  `[operations].backend`, `jail` applies (`src/config/index.ts`); without `ai-jail` (PATH or `$HX_HOME/bin`) hx refuses
  to set up the operations. `local` is an explicit opt-out and the report warns `unsandboxed_run`. This
  repository's `.hx/config.toml` declares `local` (tests with network in the gates).
- **Network is a profile permission** (Q50). Every command in the jail runs with `--no-network`
  (loopback stays; `src/operations/jail.ts`). Internet only as a tool
  (`web_fetch`/`web_search`, `src/tools/web.ts`) for a profile with `network: open` — today only
  `.ai/agents/researcher.md`. Each access becomes `web_access` in `events.jsonl`.
- **3 h wall clock, 1 h idle** (Q51). `max_wall_seconds = 10800`, `max_idle_seconds =
  3600` (default in `src/config/index.ts`); an hour without an event stops in `halted_idle`, resumable
  with `hx resume`. A child of `delegate`/`spawn_team` inherits the parent's cap (A38).
- **Machine resources** (Q48): memory/CPU cap and one heavy run at a time, with a lock
  via `HX_RUN_TOKEN` (`src/kernel/resources.ts`).
- **Git in a worktree inside the jail:** the common `.git` is mounted entry by entry, with writes only to
  `objects/`, `refs/heads/`, `logs/` and the worktree's gitdir (`src/operations/jail.ts`).

## Permission and agentic mode

- **`auto` mode** (Q55, ADR-0024): `[permissions] mode = "strict"` (default) or `"auto"`
  (`--permission-mode auto`). In auto the barrier is the jail plus a floor that nobody
  authorizes; destructive actions run only for a profile with `authority: true` (the `manager`) or with
  its `authorize`. Audit via `hx authorizations --json` (`src/permissions/auto.ts`).
  The shell does not get around a protected path: without authority, the change is undone and comes back BLOCKED (`src/permissions/shell-guard.ts`, local/jail; ADR-0024, amendment 2026-10-13). The command filter is faithful to bash (Q53): backslashes handled as in bash.
- **Honest agentic mode** (Q52): manager and children use `[budget_agentic]`; `commit`
  passes the git identity resolved on the host (project → `[git]` → `hx <hx@localhost>`,
  `src/tools/agentic.ts`); a failed commit or delegation becomes `halted_commit_failed` /
  `halted_delegation_failed` (`src/orchestrator/agentic-outcome.ts`).
- **Judges turned on in agentic mode** (ADR-0034): before `completed`, the orchestrator runs
  `completion-judge` on the final workspace (original task, `Base:`, diff and a tampering
  check in code, with no agent account); `INCOMPLETE` goes back to the manager once
  (`[agentic] completion_followups`), and whatever does not end `COMPLETE` becomes `halted_incomplete`.
  A negative verdict from a delegated judge also prevents `completed`. `spawn_team` with `select: "best"`
  applies only the winner that `selection-judge` picks consistently in both orders. `commit` returns the sha.
- **The curator's ADR** ([ADR-0035](../adr/ADR-0035-curador-worker-entrega-o-adr-no-relatorio-e-o-harness-o-grava.md)): the `spec` worker delivers the ADR in its report; the harness writes it at the reserved number, as `proposta`.
- **Automatic integration** ([ADR-0044](../adr/ADR-0044-deterministic-integration-of-approved-runs-and-cleanup-of-finished-worktrees.md), off by default): with `[integrate] enabled` or `hx run --integrate`, a `completed` run with green gates and an approved review is merged `--no-ff` by hx (not an agent) in a scratch worktree, re-gated, pushed to `<remote>/<target>` and its worktree and branch removed; a conflict aborts (`integration_conflict`). `hx worktrees clean [--dry-run]` removes merged, clean, unlocked worktrees.
- **Lessons from the observatório** (Q57): an IMPLEMENT that hits the limit after writing runs the
  gates (`implement_limit_salvaged`); `exploration_nudge_after` dropped from 12 to 8
  (`.hx/config.toml`); the cutoff has fired in real runs (L13, Q62). The nudge now ends the result of the read that crosses the threshold (`[context] exploration_nudge = "tool_result"`, default; `"user_message"` is the old separate turn); `report.json` `exploration` holds nudges, limit and reads after the first nudge, to compare modes.

## Models and proxy

- Everything through the local **CLIProxyAPI** (`127.0.0.1:8317/v1`, ADR-0010). **Default main
  `claude-sonnet-5-5`** since 2026-10-08 (the Codex quota for `gpt-5.5` ran out); `manager`/`planner`
  on `claude-opus-5-5`; reviewer, judges and oracle on `gpt-5.6-terra` (ADR-0013/ADR-0030);
  `reader`/`researcher` on `gpt-oss-120b-medium`. Default chains: note of 2026-10-08 in ADR-0030. **This repo** (2026-10-14): `family_guard = "model"`, judges on `claude-opus-5-5` and readers on Haiku via `[models.profiles]`, OpenAI only as fallback (ADR-0030 amendment).
- **Fallback** in `[fallback_models]`, without cycles; `model_fallback` marks each switch (Q54).
  `hx doctor` probes each model (`ok`, `sem cota até <data>`, `não servido`, `erro`) and states the
  fallback used; `--no-probe` skips it, `--verbose`/`--json` give the technical form of the failures.
- **Model out of the chain until its quota returns** (`model_not_found`, Q54; quota 429, Q60): reset read from the 429
  (CLIProxy, Codex `resets_in_seconds`/`resets_at`, Gemini `Resets in`; `src/kernel/cooldown.ts`), up to 6 h
  per process, 15 min with no readable reset; the ordinary 429 still has no memory (`test/kernel/llm-cooldown.test.ts`).
- **Effort per model** ([ADR-0042](../adr/ADR-0042-esforco-de-raciocinio-por-modelo-model-effort-e-effort-no-llm-call.md)):
  `[model_effort]` (glob → `reasoning_effort`, without `temperature`); `llm_call` records `effort` and `finishReason`,
  and `llm_start` is emitted before each call in the loop (`src/kernel/loop.ts`).
- **Default `[quota]`** (`DEFAULT_QUOTA`, `src/config/index.ts`): without the section, `gpt-*`→codex, `claude-*`→claude,
  `gemini-*`→gemini and `llm_call` records `provider`; `hx init` writes it; the subscription caps remain off.
- **A correction that does not progress stops**: without a different `models.strong`, `halted_max_corrections` + `escalation_skipped`;
  a CORRECT blocked by BLOCKED without changing the diff, or repeating it, stops in `halted_needs_authority` (ADR-0024, amendment 2026-10-13).
- **Per-criterion review** ([ADR-0043](../adr/ADR-0043-revisao-por-criterio-rodadas-por-progresso-e-painel-de-juizes.md)): `criteria` ledger with evidence, re-review by delta, rounds while the failing set shrinks (`halted_no_progress`, cap `max_review_rounds` 8) and a panel with `gemini-3-flash` when the reviewer degrades.
- **`stream_options` refused** (Q58): retries without streaming and remembers; if that fails, it falls to
  the fallback (`llm_stream_disabled`).
- **Langfuse turned off** since 2026-10-05 (`[observability] enabled = false`, `298243c`):
  the trace stays in `events.jsonl`, read by the observatório.
- **Payloads recorded by default** since 2026-10-06 (operator's decision, amendment to Q09 of
  SPEC-0013): every run, headless included, records in `events.jsonl` what went to the model and what
  came back, already through the central redaction (`src/kernel/redact.ts`); `[observability] log_payloads = false`
  or `HX_LOG_PAYLOADS=0` turn it off.
- **Central run registry** in `$HX_HOME/runs/index.jsonl` (`src/observability/run-index.ts`):
  the observatório finds runs from projects outside its configuration; the agentic `report.json` keeps the
  manager's `finalMessage`, which `hx_report` returns. ADR-0039: `observatorio/` in the repo, `hx observatorio`, `hx pause|continue|runs rm` (detached run or `hx run`: frozen by scope/SIGSTOP; a run in a host process, like MCP's `hx__<workflow>` and the interactive session: cooperative pause in the agent's loop, `pausing` until `run_pause_ack`, and `rm --force`/`hx_interrupt` via `interrupt.json`, with no signal to the host). [ADR-0040](../adr/ADR-0040-metadados-da-sessao-do-claude-code-nos-runs-do-hx-e-relatorio-de-gastos-no-observatorio.md): `hx cc statusline|hook|install` link each run to the Claude Code session (`ccSession` in MCP; sessions and Gastos in the observatório).
- **Run names** (2026-10-14, `src/observability/run-name.ts`): every run gets a ≤ 48-char name derived from its task at no cost (task file slug, issue title, `# title`, first `## Goal` sentence, or first line), or a model title with `[naming] model` (agent `namer`, 15 s, falls back silently); `run_named` event, `name` in report/state/index, `hx_runs`/`hx_status`, `hx stats`, the observatório list and detail header; `hx runs rename <runId> "<name>"` sets it by hand.
- **Observatório**: what changed on 2026-10-12 (pending payload, LLM in flight, alerts, cost per phase, API cache) is in [Current state of the observatório and of measurement](estado-atual-do-observatorio-e-da-medicao.md).
- **Stale observatório API** (2026-10-14, `observatorio/tui/stale.go`): `hx observatorio` passes `HX_OBSERVATORIO_BUILD` (`<version>+<commit>`) to the TUI, which compares it with `GET /api/version`; an observatório API of another build (or pre-endpoint) on the port, owned by the same user, is stopped (SIGTERM, 3 s, SIGKILL) and replaced; any other listener is never killed, only a one-line notice.

## MCP, workers, wiki and memory

- **MCP as an asynchronous control plane** (Q56, ADR-0025): `hx mcp` runs outside the jail;
  `hx_start` launches the detached run and returns the id, plus `hx_status`, `hx_wait` (≤ 300 s),
  `hx_report`, `hx_runs`, `hx_interrupt` (`src/mcp/control-tools.ts`); pid and log in
  `.ai/runs/<id>/process.{json,log}`. Registered through the repository's `.mcp.json`. Validated
  end to end with the real `hx run` on 2026-10-05: `hx_start` in ~100 ms and an invalid key
  ending in `halted_llm_error` within seconds (Q56.8).
- **Workers** (ADR-0016, SPEC-0011): run outside ai-jail's `--lockdown`, with
  explicit hardening; reads in the hx process under `src/workers/scoped-fs.ts`,
  writes executed in the jail only in `write_paths`; an unavailable jail fails before the model
  (`WorkerSetupError`, A18).
- **Wiki curator as a worker** (Q44): the `spec` workflow's DRAFT and CORRECT run in the
  `wiki-curator` worker (`.hx/workers.toml`), which only writes to `docs/**`.
- **Navigation via LSP** (SPEC-0017, ADR-0029): native read-only tools `lsp_definition`,
  `lsp_references`, `lsp_hover`, `lsp_diagnostics`, with an in-house LSP client (`src/lsp/client.ts`)
  and a server declared in `[[lsp.servers]]` (opt-in; hx does not install a language server).
  The default profiles list `lsp_*` (`reader`/`reviewer`/`planner`, judges and review passes: reading; `main`/`implementer`/`simplifier`: diagnostics too; SPEC-0017 §9; list in `test/lsp/profiles.test.ts`) and lose them silently without `[[lsp.servers]]`; `hx init` writes the commented example per stack.
- **ai-memory** (Q43, ADR-0021/0022): MCP client at `{url}/mcp`, port 49374
  (`src/config/index.ts`); the end of the run closes memory without deleting history (Q49). An
  export becomes a raw source with `hx wiki ingest <arquivo> --from-ai-memory` (Q46), which the
  curator distills by hand.

## Profiles, skills and new project (ADR-0026)

- **Default team always present:** `manager` (orchestrator), `main`, `implementer`, `reader`,
  `researcher`, `reviewer` (also the tester), `planner` and `curator`, plus the skills from `.ai/skills/`
  (`implementacao`, `planejamento`, `conflitos-de-merge`, `tdd`, `wiki`, the `hx-*` ones and the rest), in
  every project, without `hx init` and with an old `.hx/lib` (`src/config/builtin-floor.ts`; tests PP.5–PP.7).
- **Profiles of 2026-10-08** (research in `pesquisas/agentes/`, one `JULGAMENTO.md` per role):
  the eight above rewritten, plus three judges (`completion-judge`, `selection-judge`,
  `proposal-arbiter`) and five optional roles (`security-reviewer`, `oracle`, `test-engineer`,
  `simplifier`, `silent-failure-hunter`), all in `.ai/agents/`. Judges and optional roles
  return JSON validated by `output_schema` with `summary_pt`; the ones that judge run on
  `gpt-5.6-terra`, a different family from the implementation (ADR-0013). Apart from `completion-judge` and
  `selection-judge` in agentic mode (ADR-0034) and the optional `implement` steps (ADR-0032), none is called automatically: the `manager` and
  `main` reach them through `delegate`/`spawn_team`, which list
  every loaded profile (except `main`). Since the embedded floor is the whole `.ai/agents` directory
  (ADR-0026), the optional ones also reach every project. Guards in
  `test/subagents/perfis-repo.test.ts` (they load, lint is clean, tools and skills exist).
- **The `implementer` contract:** report in English; the 1st line is `DONE`,
  `DONE_WITH_CONCERNS`, `NEEDS_CONTEXT` or `BLOCKED`, and each criterion is `done`,
  `already met` or `pending`. The `manager` reads the token (the child's `ok` only reflects the loop) and
  translates the states into **feito/já cumpria/pendente** in the final report. The `manager` always judges
  before `commit` (completion judge when listed, otherwise `reviewer`) and corrects at
  most twice per criterion; the `orquestracao-de-time` skill follows the same rule.
- **Skills the new profiles require:** `revisao-dois-eixos` (the `reviewer` delegates the
  procedure to it) and `pesquisa-com-evidencias` with `delegating.md` (verification step,
  stopping rule, tags) adopted from the consolidated version; the `wiki-curator` worker receives
  `wiki`, `adr` and `modelo-de-dominio` (`.hx/workers.toml`, vanilla `curator`, `hx init`), without
  which the `curator`'s eager `modelo-de-dominio` was silently dropped in the worker
  (`test/workers/wiki-curator.test.ts`, R4).
- **Skill kit of 2026-10-08** (research in `pesquisas/skills/`, `KIT.md` and one
  `JULGAMENTO.md` per skill): 24 skills in `.ai/skills/`. Development: `implementacao`,
  `tdd` (measured text kept; the consolidated one waits for a k=3 eval), `diagnostico-de-bugs`,
  `conflitos-de-merge`, `modulos-profundos`, `revisao-dois-eixos` and the new
  `navegacao-de-codigo`, `refatoracao-ampla`, `ci-vermelho`. Planning and knowledge:
  `planejamento`, `orquestracao-de-time`, `modelo-de-dominio`, `pesquisa-com-evidencias`,
  `wiki`, `adr`. Operator (`audience: operator`, outside the run's catalog): `hx-orientation`
  (entry point; replaced the `hx` skill), `hx-choosing-flows`, `hx-writing-prompts`,
  `hx-creating-agents`, `hx-authoring-workflows` (project workflows in `.ai/workflows/`, with a tested example), `hx-observing-runs`, `hx-delivering-work`, `hx-recovering-runs`,
  `hx-configuring-projects`, `hx-measuring-changes`.
- **How the skill reaches the agent** (ADR-0033): eager (`eager_skills`), named in the task
  (CORRECT names `diagnostico-de-bugs` on the 2nd failure of the same gate; `hx fix-ci` names
  `ci-vermelho`) or, with less guarantee, in the profile body and in the catalog.
  `<available_skills>` is per profile: `skills:` in the frontmatter (today `planner`, `researcher`,
  `curator`), without the operator ones by default, and none for a profile without `skill_open`.
- **`run_inspect`** (`manager` profile) and **`hx_inspect`** (MCP): the run's trace by agent, child,
  failure and cost, without the prompt or the model's output (`src/observability/run-inspect.ts`).
- **`hx init`** sets up the repository pattern (`AGENTS.md` is the single source; `CLAUDE.md` imports it) and copies
  profiles and skills into `.ai/` with hashes; `hx upgrade` only updates the untouched ones (ADR-0036). Bun preset: `bun run lint` gate only with `scripts.lint` (ADR-0038).
- **External endpoint** (0.4.0, 2026-10-13): `hx init`/`hx setup --llm-url --llm-key-env --model --judge-model` write `[llm]`, `[models]` (`panel_reviewer = []`) and `[models.profiles]` for every profile with `model:` (judges → `--judge-model`);
  `hx setup` guides in the terminal (`/models`, key in `.env`); `--sandbox` downloads the validated ai-jail to `$HX_HOME/bin` (SHA-256 checked).
  The doctor fails a judge without a model the guard accepts (ADR-0030); the endpoint messages are neutral; `hx help`.
- **Managed model stack** (2026-10-19, [ADR-0045](../adr/ADR-0045-hx-setup-manages-cliproxy-and-with-consent-the-user-s-claude-code-statusline.md),
  [ADR-0046](../adr/ADR-0046-the-anthropic-shim-moves-into-hx-and-fronts-every-model-provider.md)): `hx setup` opens a provider menu
  (OpenAI, Claude, Gemini, Other). The login providers install CLIProxy 8.0.17 from inside the hx binary (embedded per build target by `scripts/build.mjs`, pinned SHA-256; download as fallback) when missing, write its config and
  `cliproxy.service` only when missing, run the OAuth login with `-no-browser` (Gemini goes through `-antigravity-login`) and point hx
  at the shim, which now lives in `src/shim/` and runs as `hx shim serve` (`hx-shim.service`, `$HX_HOME/shim.toml`, `shim.env`).
  Other offers OpenRouter / NVIDIA NIM as shim upstreams or a direct endpoint. `hx proxy login|status|up|down|restart|logs|install`
  drives both services; in a terminal both run as an ink TUI (`src/tui/setup-ui.tsx`: arrow-key lists, filterable models,
  masked keys, the login box; `HX_PLAIN=1` keeps line prompts) (`login` without a provider shows a menu; over SSH, OpenAI uses the device-code login and Claude/Gemini print
  the `ssh -L` tunnel for their callback port); an expired subscription login (`503 auth_unavailable`) fails runs at once with
  `rode hx proxy login <provider>` and shows as `sem login` in `hx doctor`; `hx cc user-statusline [--remove]` (also offered by the setup) adds active runs to the user's Claude Code
  statusline, keeping the original.
- **Opt-in PLAN phase** (Q36): `hx run --plan` runs the `planner` profile before IMPLEMENT, with
  writes confined to `.ai/runs/<id>/plan.md`; the plan reaches the implementer in `<plan>`.
- **Optional `implement` steps** (ADR-0032), off by default in `[workflow]`:
  `oracle` on CORRECT number N (advice in the handoff; high `blocker` → `halted_advisor_blocker`),
  REPRODUCE phase (`test-engineer` confined to `test_paths`; the orchestrator requires a failure first,
  and the tests become frozen gates), SIMPLIFY phase (red restores the snapshot) and
  `security`/`silent-failure` passes chosen by a rule on the diff, with the verdict in code
  (`src/workflows/steps.ts`, `test/workflows/optional-steps.test.ts`).
- **Context from stable to volatile** (Q41): instructions → skills → `<run_context>` → `<wiki>` →
  `<wiki_preload>` → design → `<task>`. For Claude, `cache_control` at the end of `<run_context>`
  (Q41.3, `src/kernel/prompt-cache.ts`; `cacheHitRate` k=3 from 66.98% to 88.32%) and, on the default
  endpoint, the system in the 1st user message (`[llm].system_in_first_message`, 0.4.1).
- **Lint of skills and profiles** in `hx wiki lint` (RESEARCH-0004): `name`, `description` with
  "Use when", body < 500 lines, references one level deep, table of contents above 100 lines; and the
  `// decisão: ADR-NNNN` links in the code checked against the ADRs. Index with one line per page (`src/wiki/index-gen.ts`).

## Measurement

Eval suites, baselines, per-skill evals and measured open items: [Current state of the observatório and of measurement](estado-atual-do-observatorio-e-da-medicao.md).

## Distribution

- **`v0.2.0`** (2026-10-12) in the private repo and in the `hx-releases` mirror (ADR-0018), assembled by hand with Actions
  blocked by billing: npm at `0.1.0` and ssh/Windows e2e without CI until the tag's *Release* runs again
  ([Publishing a stable release](publicar-uma-release-estavel.md)).
- **`~/.local/bin/hx-exe`**: `bun run install:local` (and the `post-merge` hook on `main`) recompiles and swaps it
  atomically ([Installing the local hx after a merge](instalar-o-hx-local-depois-do-merge.md)).
