---
title: Current state of hx
type: concept
status: current
updated: 2026-10-21
confidence: high
summary: What hx does today (release 0.6.1, 2026-10-22), each capability with the SPEC-0013 item, the ADR, the file or the test that backs it.
sources: docs/adr/ADR-0042-esforco-de-raciocinio-por-modelo-model-effort-e-effort-no-llm-call.md, docs/adr/ADR-0039-observatorio-vive-no-repositorio-do-hx-pausar-continuar-e-apagar-runs.md, docs/spec/SPEC-0013-veracidade-medicao-e-robustez.md, docs/adr/ADR-0026-piso-embutido-de-perfis-e-skills-e-padrao-de-repositorio-do-hx-init.md, docs/adr/ADR-0009-abstracao-de-operacoes.md, docs/adr/ADR-0016-workers-com-capacidades-declarativas.md, docs/adr/ADR-0024-modo-de-permissao-auto-agentes-decidem-dentro-do-jail-e-de-um-piso-deterministico.md, docs/adr/ADR-0025-mcp-do-hx-como-plano-de-controle-assincrono-fora-do-jail.md, docs/adr/ADR-0018-hx-como-executavel-portatil.md, .hx/config.toml, src/config/index.ts, src/operations/jail.ts, src/kernel/llm.ts, .ai/agents/reviewer.md, .hx/workers.toml
---

# Current state of hx

Base: the `0.6.0` release (2026-10-22): `0.5.0` plus the run-error and prompt audit of 2026-10-20…22 (delivered work
no longer a failure, OOM spares hx, agentic resume, skills routed by code, push-or-PR delivery, weekly prices, `low`
effort on Sonnet 5.5); `0.6.1` adds the Windows fixes (proxy and shim started without systemd, no console windows).
Each bullet cites where to check it; the chronology is in [History of hx](historia-do-hx.md).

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
- **Machine resources** (Q48, OOM amendment): memory/CPU cap, one heavy run at a time; tools spawn at `oom_score_adj`
  1000 (hx is not the victim), `--agentic` checkpoints `state.json` for `hx resume`, dead pids close `halted_killed`.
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
- **Automatic integration** ([ADR-0044](../adr/ADR-0044-deterministic-integration-of-approved-runs-and-cleanup-of-finished-worktrees.md), off by default): with `[integrate] enabled` or `hx run --integrate`, a `completed` run with green gates and an approved review is delivered by hx (not an agent): `delivery = "push"` merges `--no-ff` in a scratch worktree, re-gates, pushes `<remote>/<target>` and removes the run's worktree and branch (a conflict aborts, `integration_conflict`); `delivery = "pr"` pushes the run's branch and opens a PR (`draft` optional), keeping the worktree until it merges. The `pr-writer` profile writes the PR text and the merge body (report fallback). Under `family_guard = "model"` same-family review integrates with `same_family_review_accepted` (2026-10-21). `hx worktrees clean [--dry-run]` removes merged, clean worktrees, archiving run traces first. A COMPLETE reached only through unverifiable criteria does not integrate.
- **Lessons from the observatório** (Q57): an IMPLEMENT that hits the limit after writing runs the
  gates (`implement_limit_salvaged`); `exploration_nudge_after` dropped from 12 to 8
  (`.hx/config.toml`); the cutoff has fired in real runs (L13, Q62). The nudge now ends the result of the read that crosses the threshold (`[context] exploration_nudge = "tool_result"`, default; `"user_message"` is the old separate turn); `report.json` `exploration` holds nudges, limit and reads after the first nudge, to compare modes.
- **Outcome audit of 329 runs** (2026-10-21): an IMPLEMENT/CORRECT that hits the exploration limit without writing gets one last
  write turn (`exploration_last_call`); salvage and REVIEW diff from the phase/run base, so committed work counts; a failed delegation
  followed by commit + judge COMPLETE is a warning; the agentic `commit` runs the wiki gate and a criterion the judge cannot verify in
  the sandbox is a warning (`criterion_unverifiable`), not `halted_incomplete`.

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
- **Prices refresh weekly** (2026-10-21, [ADR-0048](../adr/ADR-0048-model-prices-and-context-windows-refresh-weekly-from-the-litellm-catalog.md)): `hx prices update` writes the LiteLLM catalog to `$HX_HOME/pricing.json` (`--instalar`: weekly `hx-precos.timer`); cost = `[prices]` > cache > built-in, proxy id matched to a catalog key (`[prices.aliases]` wins), cache window when `[model_catalog]` lacks it; `hx prices status` per model, `hx doctor` warns when absent or > 14 days. hx refreshes a missing or week-old `pricing.json` in the background at the start of a run (`hx run`; skipped under `--offline` or `HX_NO_PRICES_REFRESH=1`, at most one attempt per 6 h), so the timer is optional (2026-10-22, machines without systemd).
- **Default `[quota]`** (`DEFAULT_QUOTA`, `src/config/index.ts`): without the section, `gpt-*`→codex, `claude-*`→claude,
  `gemini-*`→gemini and `llm_call` records `provider`; `hx init` writes it; the subscription caps remain off.
- **A correction that does not progress stops**: without a different `models.strong`, `halted_max_corrections` + `escalation_skipped`;
  a CORRECT blocked by BLOCKED without changing the diff, or repeating it, stops in `halted_needs_authority` (ADR-0024, amendment 2026-10-13).
- **Review and cache** (2026-10-21): the reviewer gets `<project_instructions>`/`<project_context>`; a diff over 12,000 chars becomes `--stat` + per-file budget + the list of cut files; a quota 429 cools down every model of that provider (`provider_cooldown`); `model_family_*` once per agent loop; a second cache breakpoint closes the first user message; a judge of the implementer's family accepted by `family_guard = "model"` raises no observatório alert.
- **Per-criterion review** ([ADR-0043](../adr/ADR-0043-revisao-por-criterio-rodadas-por-progresso-e-painel-de-juizes.md)): `criteria` ledger with evidence, re-review by delta, rounds while the failing set shrinks (`halted_no_progress`, cap `max_review_rounds` 8) and a panel with `gemini-3-flash` when the reviewer degrades.
- **`stream_options` refused** (Q58): retries without streaming and remembers; then the fallback (`llm_stream_disabled`).
- **Langfuse off** since 2026-10-05; the trace lives in `events.jsonl`. **Payloads recorded by default** (2026-10-06,
  amendment to Q09): what went to the model and back, through `src/kernel/redact.ts`; `log_payloads = false` turns it off.
- **Central run registry** in `$HX_HOME/runs/index.jsonl` (`src/observability/run-index.ts`):
  the observatório finds runs from projects outside its configuration; the agentic `report.json` keeps the
  manager's `finalMessage`, which `hx_report` returns. ADR-0039: `observatorio/` in the repo, `hx observatorio`, `hx pause|continue|runs rm` (detached run or `hx run`: frozen by scope/SIGSTOP; a run in a host process, like MCP's `hx__<workflow>` and the interactive session: cooperative pause in the agent's loop, `pausing` until `run_pause_ack`, and `rm --force`/`hx_interrupt` via `interrupt.json`, with no signal to the host). [ADR-0040](../adr/ADR-0040-metadados-da-sessao-do-claude-code-nos-runs-do-hx-e-relatorio-de-gastos-no-observatorio.md): `hx cc statusline|hook|install` link each run to the Claude Code session (`ccSession` in MCP; sessions and Gastos in the observatório).
- **Run names** (2026-10-14, `src/observability/run-name.ts`): every run gets a ≤ 48-char name derived from its task at no cost (task file slug, issue title, `# title`, first `## Goal` sentence, or first line), cut at a word boundary with no "…" and no dangling stopword (0.5.0), or a model title with `[naming] model` (agent `namer`, action + object in ≤ 6 words, 15 s, falls back silently), which `hx init`/`hx setup` write with the main model; `enabled = false` turns it off. `run_named` event, `name` in report/state/index, `hx_runs`/`hx_status`, `hx stats` and the observatório; `hx runs rename <runId> "<name>"` sets it by hand.
- **Observatório**: the changes of 2026-10-12 and of 0.5.0 (stage cards, agents/criteria tabs, live screen, aggregates dashboard, btop panel boxes, dashboard on the runs screen) are in [Current state of the observatório and of measurement](estado-atual-do-observatorio-e-da-medicao.md).
- **Stale observatório API** (2026-10-14, `observatorio/tui/stale.go`): `hx observatorio` passes `HX_OBSERVATORIO_BUILD` (`<version>+<commit>`) to the TUI, which compares it with `GET /api/version`; an observatório API of another build (or pre-endpoint) on the port, owned by the same user, is stopped (SIGTERM, 3 s, SIGKILL) and replaced; any other listener is never killed, only a one-line notice.

## MCP, workers, wiki and memory

- **MCP as an asynchronous control plane** (Q56, ADR-0025): `hx mcp` runs outside the jail;
  `hx_start` launches the detached run and returns the id, plus `hx_status`, `hx_wait` (≤ 300 s),
  `hx_report`, `hx_runs`, `hx_interrupt` (`src/mcp/control-tools.ts`); pid and log in
  `.ai/runs/<id>/process.{json,log}`. Registered through the repository's `.mcp.json`. Validated
  end to end with the real `hx run` on 2026-10-05: `hx_start` in ~100 ms and an invalid key
  ending in `halted_llm_error` within seconds (Q56.8).
- **Workers** (ADR-0016, SPEC-0011): outside ai-jail's `--lockdown`, with explicit hardening; reads under
  `src/workers/scoped-fs.ts`, writes in the jail only in `write_paths`; no jail fails before the model (A18).
- **Wiki curator as a worker** (Q44): the `spec` workflow's DRAFT and CORRECT run in the
  `wiki-curator` worker (`.hx/workers.toml`), which only writes to `docs/**`.
- **Navigation via LSP** (SPEC-0017, ADR-0029): native read-only tools `lsp_definition`,
  `lsp_references`, `lsp_hover`, `lsp_diagnostics`, with an in-house LSP client (`src/lsp/client.ts`)
  and a server declared in `[[lsp.servers]]` (opt-in; hx does not install a language server).
  The default profiles list `lsp_*` (`reader`/`reviewer`/`planner`, judges and review passes: reading; `main`/`implementer`/`simplifier`: diagnostics too; SPEC-0017 §9; list in `test/lsp/profiles.test.ts`) and lose them silently without `[[lsp.servers]]`; `hx init` writes the commented example per stack.
- **ai-memory** (Q43, ADR-0021/0022): MCP client at `{url}/mcp`, port 49374
  (`src/config/index.ts`); the end of the run closes memory without deleting history (Q49). An
  export becomes a raw source with `hx wiki ingest <arquivo> --from-ai-memory` (Q46), which the
  curator distills by hand. `hx memory status` (read-only: DB/WAL size, observations, config checked against
  ADR-0022) and `hx memory manutencao [--instalar]` (rotated backup, forget-sweep report, compact only above
  200 MB; daily `hx-memoria.timer`), 0.5.0; the ai-memory `PostToolUse` hook is cut where Claude Code runs interactively (ADR-0022 amendment, 2026-10-19).

## Profiles, skills and new project (ADR-0026)

- **Default team always present:** `manager` (orchestrator), `main`, `implementer`, `reader`,
  `researcher`, `reviewer` (also the tester), `planner` and `curator`, plus the skills from `.ai/skills/`
  (`implementacao`, `planejamento`, `conflitos-de-merge`, `tdd`, `wiki`, the `hx-*` ones and the rest), in
  every project, without `hx init` and with an old `.hx/lib` (`src/config/builtin-floor.ts`; tests PP.5–PP.7).
- **Profiles of 2026-10-08** (`pesquisas/agentes/`): the eight above plus three judges (`completion-judge`,
  `selection-judge`, `proposal-arbiter`) and five optional roles (`security-reviewer`, `oracle`, `test-engineer`,
  `simplifier`, `silent-failure-hunter`), returning JSON validated by `output_schema`; judges run on another family
  (ADR-0013). Only the agentic judges (ADR-0034) and the optional `implement` steps (ADR-0032) run on their own; the rest
  are reached through `delegate`/`spawn_team`. Guards in `test/subagents/perfis-repo.test.ts`.
- **The `implementer` contract:** 1st line `DONE`/`DONE_WITH_CONCERNS`/`NEEDS_CONTEXT`/`BLOCKED`, each criterion
  `done`/`already met`/`pending`; the `manager` reads the token, judges before `commit` and corrects at most twice
  per criterion (same rule in `orquestracao-de-time`).
- **Skills the profiles require:** `revisao-dois-eixos` (the `reviewer`'s procedure), `pesquisa-com-evidencias` with
  `delegating.md`; the `wiki-curator` worker receives `wiki`, `adr` and `modelo-de-dominio` (`.hx/workers.toml`;
  `test/workers/wiki-curator.test.ts`, R4).
- **Skill kit** (`pesquisas/skills/`, 2026-10-08; 27 skills in `.ai/skills/`). Development: `implementacao`, `tdd`,
  `diagnostico-de-bugs`, `conflitos-de-merge`, `modulos-profundos`, `revisao-dois-eixos`, `navegacao-de-codigo`,
  `refatoracao-ampla`, `ci-vermelho`, `frontend-web` (UI: design contract, visual craft, Motion). Planning and knowledge: `planejamento`, `orquestracao-de-time`,
  `modelo-de-dominio`, `pesquisa-com-evidencias`, `wiki`, `adr`. Operator (`audience: operator`, outside the run's
  catalog): `hx-orientation` (entry point), `hx-choosing-flows`, `hx-writing-prompts`, `hx-creating-agents`,
  `hx-authoring-workflows` (deterministic workflows a project defines), `hx-observing-runs`, `hx-delivering-work`,
  `hx-recovering-runs`, `hx-configuring-projects`, `hx-measuring-changes` and `hx-planning-by-design` (2026-10-20:
  the Socratic design stage Claude Code offers before anything new, ending in the run's brief; the `CLAUDE.md` that
  `hx init` writes tells it to offer it).
- **How the skill reaches the agent** (ADR-0033): eager (`eager_skills`), named in the task by code
  (CORRECT: `diagnostico-de-bugs` on the 2nd failure of the same gate; `hx fix-ci`: `ci-vermelho`; IMPLEMENT:
  `refatoracao-ampla` for a rename/move/retype across files; by run state: `conflitos-de-merge` on a stopped merge, `frontend-web` on `hx run --ui` with the design contract applied; table in `src/skills/routing.ts`; a profile without `skill_open`, like `main`, gets the named skill's body inline) or, less reliably, profile body and catalog.
  `<available_skills>` is per profile: `skills:` in the frontmatter (today `planner`, `researcher`,
  `curator`), without the operator ones by default, and none for a profile without `skill_open`.
- **`run_inspect`** (`manager` profile) and **`hx_inspect`** (MCP): the run's trace by agent, child,
  failure and cost, without the prompt or the model's output (`src/observability/run-inspect.ts`).
- **`hx init`** sets up the repository pattern (`AGENTS.md` is the single source; `CLAUDE.md` imports it) and copies
  profiles and skills into `.ai/` with hashes; `hx upgrade` only updates the untouched ones (ADR-0036). Bun preset: `bun run lint` gate only with `scripts.lint` (ADR-0038).
- **External endpoint** (0.4.0, 2026-10-13): `hx init`/`hx setup --llm-url --llm-key-env --model --judge-model` write `[llm]`, `[models]` (`panel_reviewer = []`) and `[models.profiles]` for every profile with `model:` (judges → `--judge-model`);
  `hx setup` guides in the terminal (`/models`, key in `.env`); `--sandbox` downloads the validated ai-jail to `$HX_HOME/bin` (SHA-256 checked).
  The doctor fails a judge without a model the guard accepts (ADR-0030); the endpoint messages are neutral; `hx help`.
- **Endpoint started on demand** (2026-10-22, ADR-0046 amendment): before `hx run`/`resume`/`doctor`, a refused endpoint is started hidden in the background: `[llm] start_cmd` (platform shell, `$HX_HOME/logs/start-cmd.log`, ≤ 20 s) or, without a user systemd, the managed CLIProxy and shim (also in `hx setup` and `hx proxy up`); 401/5xx counts as up, systemd and `HX_NO_AUTOSTART=1` change nothing (`src/cli-commands/endpoint-start.ts`).
- **Managed model stack** (2026-10-19, [ADR-0045](../adr/ADR-0045-hx-setup-manages-cliproxy-and-with-consent-the-user-s-claude-code-statusline.md),
  [ADR-0046](../adr/ADR-0046-the-anthropic-shim-moves-into-hx-and-fronts-every-model-provider.md)): `hx setup` opens a provider menu
  (OpenAI, Claude, Gemini, Other). The login providers install CLIProxy 8.0.17 from inside the hx binary (embedded per build target by `scripts/build.mjs`, pinned SHA-256; download as fallback) when missing, write its config and
  `cliproxy.service` only when missing, run the OAuth login with `-no-browser` (Gemini goes through `-antigravity-login`) and point hx
  at the shim, which now lives in `src/shim/` and runs as `hx shim serve` (`hx-shim.service`, `$HX_HOME/shim.toml`, `shim.env`; only hx uses it, not Claude Code; `hx proxy install` refuses while the old anthropic-shim `shim.service` holds port 8788).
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
- **Context from stable to volatile** (Q41): instructions → skills → design → `<run_context>` → `<wiki>` →
  `<wiki_preload>` → `<task>` (P2, 2026-10-21: `<wiki>` for `main`/`manager` lists only the pages matching the task plus the entry page when the wiki has > 25 live pages; `<wiki_preload>` adds ≤ 3 ADRs from the `decisão` markers of files the task names; a read-only child/worker sees no write commands nor gates it cannot run). For Claude, `cache_control` at the end of `<run_context>`
  (Q41.3, `src/kernel/prompt-cache.ts`; `cacheHitRate` k=3 from 66.98% to 88.32%) and, on the default
  endpoint, the system in the 1st user message (`[llm].system_in_first_message`, 0.4.1).
- **Lint of skills and profiles** in `hx wiki lint` (RESEARCH-0004): `name`, `description` with
  "Use when", body < 500 lines, references one level deep, table of contents above 100 lines; and the
  `// decisão: ADR-NNNN` links in the code checked against the ADRs. Index with one line per page (`src/wiki/index-gen.ts`).

## Measurement

Eval suites, baselines, per-skill evals and measured open items: [Current state of the observatório and of measurement](estado-atual-do-observatorio-e-da-medicao.md).

## Distribution

- **`0.6.1`** (2026-10-22) is the version in `package.json`; `0.6.0` is on npm and on the `hx-releases` mirror. GitHub Actions is blocked by billing since 2026-10-14, so releases go out through
  `scripts/release-manual.sh` (`build` → `github` → `mirror` → `npm`), and the Windows/ssh e2e have no CI
  ([Publishing a stable release](publicar-uma-release-estavel.md)).
- **`~/.local/bin/hx-exe`**: `bun run install:local` (and the `post-merge` hook on `main`) recompiles and swaps it
  atomically ([Installing the local hx after a merge](instalar-o-hx-local-depois-do-merge.md)).
