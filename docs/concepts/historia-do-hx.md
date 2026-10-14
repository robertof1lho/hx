---
title: History of hx
type: concept
status: current
updated: 2026-10-06
confidence: medium
summary: Condensed chronology of hx — from the initial research to Phase 9 (SPEC-0013, up to Q62) — with the ADR or spec that records each turning point.
sources: docs/spec/SPEC-0001-fiacao-inicial.md, docs/adr/ADR-0004-claude-por-assinatura-e-agente-nao-modelo.md, docs/adr/ADR-0006-modo-agentic-orquestrador-e-o-modelo.md, docs/adr/ADR-0009-abstracao-de-operacoes.md, docs/adr/ADR-0015-reescrita-typescript.md, docs/spec/SPEC-0010-pilha-cc-hx-observabilidade.md, docs/spec/SPEC-0011-workers-declarativos-e-delegacao-segura.md, docs/adr/ADR-0018-hx-como-executavel-portatil.md, docs/spec/SPEC-0013-veracidade-medicao-e-robustez.md, docs/concepts/lacunas-e-gatilhos.md
---

# History of hx

Actual chronological order, condensed from the old `HANDOFF.md` and from `git log --first-parent
main`. The full detail and "why" are in the cited ADRs; this page only gives the thread.

## 1. Research and initial wiring (Python)

- **Architectural research** with primary sources (Anthropic "Building Effective Agents",
  Cognition "Don't Build Multi-Agents", SWE-bench Verified × Pro). The full report
  stayed in the original conversation and **is not in the repository**.
- **Runnable MVP** (SPEC-0001) and the three foundational ADRs: a single `AgentLoop` with roles
  as profiles (ADR-0001), skills with progressive disclosure (ADR-0002) and a deterministic
  orchestrator, the machine `IMPLEMENT → VALIDATE → CORRECT ↺ → REVIEW → DONE` (ADR-0003).

## 2. Subscription, skills and agentic mode

- **Claude via subscription does not expose completion**; the sanctioned path was `claude -p`
  (without `--bare`), a whole agent, not a model. That gave birth to the profile's `runtime` field
  and two budgets (`max_usd` × subscription quota) — ADR-0004, later superseded by
  ADR-0013 when CLIProxy started exposing Claude as a model (ADR-0010).
- **Skills rewritten** from `mattpocock/skills`, with `eager_skills` for runtimes
  without `skill_open` (ADR-0005).
- **Agentic pivot:** benchmarks showed naive multi-agent setups making sequential code worse,
  but the *map-reduce-and-manage* format works in production. Decision: a new mode **alongside**
  the deterministic one (`hx run --agentic`, `manager` profile, `spawn_team`); `commit` always
  runs the gates first (ADR-0006).

## 3. Gaps closed by the comparison with Pi

Context compaction with a deterministic trigger and cutting only at a turn boundary
(ADR-0007); interceptive hooks, filter and gate, a vetoed tool never runs
(ADR-0008); pluggable `Operations` — local, ssh, container (ADR-0009). The mapping from the
decodingai.com blog reinforced ADR-0009 and became [Gaps and triggers](lacunas-e-gatilhos.md).

## 4. Rewrite in TypeScript on Bun

ADR-0015, SPEC-0005..0009, five phases (core, tools, hooks/operations/agentic,
TUI in React Ink, compaction), done on 2026-09-05. What remained were the T1–T3 rules in
`CLAUDE.md`: zero runtime dependencies in the core, strict TS, `// paridade:`.

## 5. Phases 6–8: Claude Code ↔ hx stack, workers, portable executable

- **Phase 6 (SPEC-0010):** workflow registry, `hx mcp`, `ai-jail` + `hx doctor`,
  opt-in memory via `ai-memory` (PRs #3–#9).
- **Phase 7 (SPEC-0011, ADR-0016):** declarative workers, effective capability
  `vanilla ∩ projeto ∩ grant`; implemented on 2026-10-01.
- **Phase 8 (ADR-0017, ADR-0018):** web design contract (SPEC-0012, 8a.1–8a.3); portable
  build, `hx init`/`upgrade`/`version`; integration through `.hx/`; distribution through
  GitHub Releases (`v0.1.0-rc1` published and installed). Since 2026-10-05 Ubuntu only
  (ADR-0023).
- **Observability and resilience (2026-10-01):** Langfuse on SDK v5 with correlation by
  trace id (amendment to ADR-0011); model fallback on 429 via `[fallback_models]`.

## 6. Phase 9 — truthfulness, measurement and robustness (SPEC-0013)

| Period | Deliveries (SPEC-0013 items) |
|---|---|
| Waves 1–5 | honest outcome, API-equivalent cost, central redaction, per-token shell, `hx eval` with baseline, `hx resume`, snapshot/revert |
| Wave 6 | coexistence of wiki × ai-memory × compaction × cache × ai-jail; wiki curator as a worker (Q44); `jail` becomes the default backend (Q31, addendum to ADR-0009) |
| Audit | a skeptical review of waves 1–5 found bugs that passed every test; R1–R8 and S1–S6 fixed each one with a test that fails without the fix (§12) |
| Waves 7–8 | memory/CPU cap and one heavy run per machine (Q48); the end of the run closes memory (Q49, ADR-0022) |
| Waves 9–11 | network as a profile permission (Q50); 3 h wall clock and 1 h idle (Q51); honest agentic mode (Q52) |
| Waves 12–15 | command filter faithful to bash (Q53); per-call measurement and proxy noise (Q54); `auto` permission mode (Q55, ADR-0024); asynchronous MCP outside the jail (Q56, ADR-0025) |
| Waves 16–19 | lessons from the observatório runs (Q57); `stream_options` refused (Q58); `observatorio` eval suite (Q59); exhausted-quota 429 remembered (Q60) |
| Wave 20 | `observatorio` suite with 6 cases, a gate that sees a red test, a reviewer that always gives a verdict (Q61); conditional open items measured with real data (Q62) |

In parallel, `docs/` became an LLM wiki maintained by agents (ADR-0019 to ADR-0021), and on
2026-10-06 `HANDOFF.md` was replaced by the concept pages.

## Lessons that run through the history

- **A green test is not proof.** The audit and real validation found defects that no
  test saw (ai-jail without `cwd = root`, `find -printf` missing in busybox, eval without
  `node_modules` in the jail, `hx eval` that since Q48 had not been running the real agent — A70).
- **Measure before implementing.** Q62 closed four conditional items with data instead
  of building them just in case (A80).
