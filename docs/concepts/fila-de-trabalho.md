---
title: Work queue
type: concept
status: current
updated: 2026-10-07
confidence: medium
summary: What is left to do in hx, in order of readiness — next steps, trigger-only items and what is out of scope —, pointing to the spec or item that decides each one.
sources: docs/spec/SPEC-0013-veracidade-medicao-e-robustez.md, docs/research/RESEARCH-0004-repositorio-pronto-para-agentes-e-llm-wiki-referencias-e-recomendacoes.md, docs/spec/SPEC-0014-portabilidade-generalizacao-e-robustez-do-hx.md, docs/concepts/lacunas-e-gatilhos.md, docs/debts/technical/2026-09-04-control-center-e-observabilidade.md, docs/spec/SPEC-0012-contrato-de-design-web.md, docs/concepts/publicar-uma-release-estavel.md
---

# Work queue

The queue from the old `HANDOFF.md`, reviewed against SPEC-0013 up to Q62 (2026-10-06). The
source of truth for each row is the cited spec; this page only orders them. Project
principle: a "trigger-only" item is not built before the trigger fires
([Overview](visao-geral-e-por-onde-comecar.md)).

## Next steps

| Item | State | Where it is decided |
|---|---|---|
| SPEC-0016 — DDD lifecycle that closes with the feature page (domain, model, plan, evidence, documentation, changelog) | implemented (2026-10-06) | [SPEC-0016](../spec/SPEC-0016-ciclo-de-vida-ddd-que-fecha-com-a-documentacao-da-feature.md) |
| SPEC-0015 — GitHub (PR, issue, CI, Action), PR review, image, feedback by edit, declarative hooks, per-phase checkpoints, resume that warns, MCP client | implemented (2026-10-06) | [SPEC-0015](../spec/SPEC-0015-integracao-com-github-revisao-de-pr-imagem-feedback-por-edicao-hooks-checkpoints-retomada-e-cliente-mcp.md) |
| SPEC-0014 — portability, generalization and robustness, in 4 waves (fail loudly; project stack and models checked; compiled binary and distribution; execution robustness) | implemented (2026-10-06) | [SPEC-0014](../spec/SPEC-0014-portabilidade-generalizacao-e-robustez-do-hx.md) |
| Measure the new profiles (#48): `observatorio` suite k=3 on `ff451f3` × `7fd609f`, reviewer `gemini-3.1-pro-low` on both (false approvals, `halted_unreviewed`, pass@1) | blocked by quota: Gemini Pro without quota until 15/10/2026 08:53 and Codex (`gpt-5.6-terra`) until 31/10; the 2026-10-08 round stopped when Gemini ran out on case 05 (data discarded). Worktrees ready in `~/.local/share/hx-infra/medicao/`. Scheduled (2026-10-09): the `hx-medir-justa-gemini.timer` timer fires on 15/10 08:55, probes Gemini every 10 min for up to 24 h and runs `medir-justa-gemini.sh`; log in `~/.local/state/hx-infra/medir-justa-gemini.log` | SPEC-0013 Q61, ADR-0030, ADR-0031 |
| Release `v0.2.0` from `main` (new profiles, onboarding, stack presets, judges) | operator's decision: unlock GitHub Actions billing (`release.yml` publishes the binary, the `hx-releases` mirror and npm via Trusted Publishing) or publish by hand (binaries with `gh release` in `hx-releases`; manual `npm publish`) | [Publishing a stable release](publicar-uma-release-estavel.md) |
| `oficina` VM (OCI A1 4 OCPU/24 GB) to run hx in production with ai-jail | waiting for Oracle capacity ("Out of host capacity"); `hx-oficina.service` loop retrying | [Single VM, workshop with containers](estado-atual-do-hx.md) |
| Observatório inside the hx repo (every project with hx shows up in the trace), pause/continue/delete runs, forget projects, Claude Code sessions and TUI embedded in the binary | delivered (2026-10-09). Open items in progress: pausing runs hosted in MCP and interactive runs (kernel and `run-admin`) and the Gastos report with a telemetry receiver (`observatorio/src/gastos/`) | [ADR-0039](../adr/ADR-0039-observatorio-vive-no-repositorio-do-hx-pausar-continuar-e-apagar-runs.md), [ADR-0041](../adr/ADR-0041-tui-do-observatorio-embutida-no-binario-do-hx.md), [ADR-0040](../adr/ADR-0040-metadados-da-sessao-do-claude-code-nos-runs-do-hx-e-relatorio-de-gastos-no-observatorio.md) |
| Commit messages from both sides next to the conflict (KIT X7) | delivered (2026-10-09): a run that starts in a `git merge` stopped on a conflict receives `<merge_in_progress>` in `<run_context>` (conflicted files and messages from each side since the merge-base, read by the harness); `spawn_team`'s `CONFLICT:` has no commits from both sides and was left as is | `src/orchestrator/merge-in-progress.ts`; `pesquisas/skills/KIT.md` |
| Gaps of hx × other harnesses (items 1, 3 and 5 of the 2026-10-07 analysis) — record as a new research page | operator's decision | — |
| Judges with degraded family independence while Gemini and Codex are without quota: `family_guard = "prefer"` falls back to `claude-opus-5-5` and flags the run | temporary limitation (until 15/10 and 31/10) | ADR-0030 (amendment 2026-10-09) |

Done on 2026-10-06 and removed from the queue: SPEC-0013's `Status:` line with the merge of each item; `.hx/*.toml` and `.hx/lib/**` in the protected paths (`src/permissions/paths.ts`, `d23378e`); the split of `orchestrator/machine.ts` (1,778 → 917 lines, `00df427`).

Done on 2026-10-07 (wave `feat/onda-2026-10-07`, by the operator's decision): Q35 (guard), Q36 (`hx run --plan`), Q41, Q46 (`--from-ai-memory`), M3 (real `spec` workflow), SPEC-0017 (LSP, ADR-0029), lint of skills and profiles and `// decisão: ADR-NNNN` links in `hx wiki lint`, per-skill evals (`hx eval skills`); SPEC-0012 8a.4 finished (reported by the operator).

**Per-skill evals, 1st measurement (2026-10-07, k=1, 24 attempts, 23 PASS):** `conflitos-de-merge` on Haiku 4.5 with the skill 3/3 × without 2/3 (+33 p.p., and 20% fewer tokens); on Sonnet 5, 3/3 in both arms. `tdd` 3/3 in every arm, and on Sonnet 5 it cost 86k tokens with the skill × 50k without. The scenarios saturated; harder scenarios and k=3 were left out by the operator's decision.

**Measurements of 2026-10-07:** Q41.2 not met (+0.20 p.p. of cache with the new order; without `cache_control`, the cache between runs stops at the end of the system — SPEC-0013 Q41). LSP with a real server: the four tools are correct when warm (2–30 ms); the defects found (wrong answers at startup, stale copy of an already queried file, line past the end, `typescript@7` without `tsserver.js`) were fixed the same day (`0c3e1a3`) and `lsp_*` went into the default profiles (SPEC-0017 §9).

**Measurements of 2026-10-08:** Q61.5 baseline on `ff451f3` — pass@1 55.6%, 6 false approvals in 18, US$ 9.70 (SPEC-0013 Q61.5). Per-skill evals k=3 with scenarios 04–06 (`evals/results/20261007T233405Z`, `20261008T105503Z`): `tdd` on Haiku 4.5 with 8/9 × without 6/9 (+22 p.p., ~34% more tokens), on Sonnet 5 9/9 × 10/10 (no gain, ~12% more tokens); `conflitos-de-merge` on Haiku 4/9 × 5/9 and on Sonnet 8/9 × 8/9 (no gain). The skill helps the weak model in `tdd` and does not change the rest.

**Delivered on 2026-10-08:** optional `implement` steps — `oracle`, REPRODUCE, SIMPLIFY and review passes, off by default in `[workflow]` (ADR-0032); skill kit and per-profile catalog (ADR-0033); `completion-judge` and best-of-N in agentic mode, `commit` with sha (ADR-0034); the curator's ADR delivered in the report and written by the harness as `proposta` (ADR-0035). Turning the optional steps on by default depends on the measurement of the new profiles.

**Delivered on 2026-10-08 (onboarding):** `hx init` writes profiles and skills into `.ai/` (ADR-0036); guided `hx onboard`, with clean output and handoff to Claude Code (ADR-0037); a new project with its environment ready before the 1st run — stack preset, dependency setup with network through the harness and an `hx init` commit ([ADR-0038](../adr/ADR-0038-ambiente-do-projeto-pronto-antes-do-primeiro-run-presets-de-pilha-setup-das-dependencias-com-rede-pelo-harness-e-commit-hx-init.md)).

**Observatório in the binary:** the TUI (Go) goes into the hx executable and `hx observatorio serve` starts the API through hx itself ([ADR-0041](../adr/ADR-0041-tui-do-observatorio-embutida-no-binario-do-hx.md)).

## Trigger-only

Q36, Q41, Q35, Q46 and LSP (G2) left this list on 2026-10-07: the operator decided to implement them before their triggers (SPEC-0013 A81–A85). The triggers remain as an after-the-fact measurement.

| Item | Trigger | Most recent measurement (Q62, A80) |
|---|---|---|
| Replay; isolation beyond a container | [Gaps and triggers](lacunas-e-gatilhos.md) | — |

## Closed with data (do not reopen without new data)

- **Release `v0.1.0`** published (GitHub, public `hx-releases` and npm `@robertof1lho/hx`); self-sufficient binary (`bun build --compile`, ADR-0027); private repo solved by the public `hx-releases` mirror.

- **Q26 cascade** (tolerant editing): `edit_file` ERROR 1.47% against the 5% threshold.
- **Q29** (spill of large output): the excess dragged through the history is ~3.1%.
- **Q33** (parallel reads): would save 0.67% of `wall_s`.
- **`run_command` BLOCKED:** 5.5% in real runs; the 24.3% came from the smoke suite
  `df34c2d`, not from real usage (SPEC-0013 §11, L8).
- **Endless exploration** (L13): the `AgentLoop` cutoff fired 3× in real runs and the warning
  41×; the limit in code already exists.
- **Smoke case 08** (M2): frozen with the smoke suite (A71); false approval is now
  measured per attempt in `observatorio`.

## Out of scope until a product decision

- Debts #3/#4 (`docs/debts/technical/2026-09-04-control-center-e-observabilidade.md`):
  live session with `runtime: claude_agent` in interactive mode.
- Workers with runtime `claude_agent`/`claude_api` (refused by design, see
  [Known limitations](limitacoes-conhecidas.md)).
