---
title: Non-obvious caveats
type: concept
status: current
updated: 2026-10-06
confidence: medium
summary: Traps the code does not make obvious — hooks with full privilege, sandbox opt-out, budgets, subscription cost, the Langfuse id, versioned .hx/, eval and proxy — and the why behind each one.
sources: docs/adr/ADR-0008-hooks-interceptivos.md, docs/adr/ADR-0009-abstracao-de-operacoes.md, docs/adr/ADR-0006-modo-agentic-orquestrador-e-o-modelo.md, docs/adr/ADR-0011-observabilidade-via-langfuse.md, docs/adr/ADR-0016-workers-com-capacidades-declarativas.md, docs/adr/ADR-0018-hx-como-executavel-portatil.md, docs/spec/SPEC-0013-veracidade-medicao-e-robustez.md, test/kernel/runners.test.ts, src/config/index.ts, src/permissions/paths.ts
---

# Non-obvious caveats

What bites whoever only reads the code. Inherited from the old `HANDOFF.md` and checked on
2026-10-06; each item gives the why, and the mechanism is in the cited file.

## Security

- **Hooks run arbitrary code** (`.ai/hooks/*.ts`) with the full privilege of the
  hx process. Pointing the harness at an untrusted repository multiplies the risk.
  `[hooks].enabled = false` turns everything off (ADR-0008).
- **`.hx/config.toml` and `.hx/workers.toml` are not protected paths** (2026-10-06). The
  patterns in `src/permissions/paths.ts` cover the root `config.toml` and `.ai/*.toml`, not
  `.hx/`; since this repo's config moved to `.hx/` (as in every project from
  `hx init`), an agent can edit its own config without the `protected_paths` hook denying it.
  Pending: add `.hx/*.toml` to the patterns.
- **`backend = "local"` turns off the orchestrator's sandbox.** It is a conscious opt-out (the
  report warns `unsandboxed_run`); tests and projects that need the network in their gates declare
  it, like this repository's `.hx/config.toml` (ADR-0009, Q31).
- **`ContainerOperations` is not strong isolation:** shared kernel (ADR-0009).
- **Hierarchical AGENTS.md** (Q37): .ai/AGENTS.md goes in (legacy; in this repo the canonical one is the root `AGENTS.md` since 2026-10-06) along with the `AGENTS.md` files from the root down to the
  cwd, with a 32 KiB cap (`INSTRUCTIONS_MAX_BYTES` in `src/config/index.ts`); above it the most
  **general** one is lost, never the most specific, and a symlink that leaves the root is ignored
  (`instructions_skipped`).

## Budget and cost

- **`[budget_agentic]` is a safety net, not governance.** In `--agentic` the `manager`
  decides on its own when to validate, review and commit; the budget only prevents a runaway.
  Since Q52 it applies to the whole agentic run (manager and children) and `[budget]` does not
  apply to it (ADR-0006).
- **Hard spending caps are turned off** in `.hx/config.toml` (`max_usd = 0` etc.); the
  active protection is the soft warning `warn_usd`/`warn_tokens`, which emits `budget_warning` and
  continues.
- **`claude -p`'s `total_cost_usd` is not a bill on the subscription:** it is an estimate, stored
  in `spend.usdEquivalent`, outside `maxUsd`.
- **Never `--bare` on the subscription path:** it ignores the OAuth login and turns into silent
  billing by API key. Covered in `test/kernel/runners.test.ts`.

## Observability

- **The trace id in Langfuse is not the runId:** it is `langfuseTraceId(runId)` (sha256 → 32
  hex, `src/kernel/llm.ts`). The raw runId is in the metadata and in the `X-Hx-Run-Id` header
  (amendment of 2026-10-01 to ADR-0011). The export has been turned off since 2026-10-05.

## Project and distribution

- **`.hx/config.toml` and `.hx/workers.toml` are versioned on purpose.** Do not put the whole
  `.hx/` in `.gitignore`: the worker policy must be auditable in the repository
  (ADR-0016); only `.hx/bin/`, `.hx/lib/`, `.hx/VERSION` and `.ai`'s runs directory are ignored
  (ADR-0018).
- **Private repository:** `hx init`/`upgrade` require `GITHUB_TOKEN` (e.g. `gh auth
  token`), and `/releases/latest` ignores prereleases; with only the rc published, use
  `--version v0.1.0-rc1`.

## Eval and proxy

- **`hx eval`'s `--baseline` is the OUTPUT file:** pointing it at a versioned
  baseline overwrites it.
- **Claude Code's Bash tool sandbox:** refuses `bun`'s connection to the proxy on
  loopback (`curl` gets through); run the eval outside it. Observed during Q59 (2026-10-05) and
  not reproduced in this review.
- **Config precedence** (the last one wins): `~/.hx/config.toml` < `.hx/config.toml` <
  root `config.toml`; skills: embedded floor < `.hx/lib/skills` < `~/.hx/skills` < `.ai/skills`; profiles:
  embedded floor < `.hx/lib/agents` < `~/.hx/lib/agents` < `.ai/agents` < `.agents/` (ADR-0018,
  Phase 8c; the embedded floor comes from Q63 and guarantees the default profiles and skills in every project).
- **An initialized project's `.ai/` is a copy of hx, not a link** (ADR-0036): swapping the binary
  does not change the profiles and skills the project already has; run `hx upgrade` to update the
  untouched ones. An edited file is never overwritten without `--force`: look for the `*.hx-new`
  files the upgrade leaves next to them and merge by hand. Deleting the `.hx-manifest.json`
  manifest from `.ai/` makes every file that differs from hx count as edited.
- **CLIProxy:** `503 auth_unavailable` calls for redoing the provider login in the proxy; the
  proxy's catalog can end up missing a model if the refresh fails at boot, and hx then
  removes it from the chain for 15 min (Q54). Never read or version `.env` or the proxy's
  `config.yaml`.
