---
title: Current state of the observatório and of measurement
type: concept
status: current
updated: 2026-10-20
confidence: high
summary: What hx's observatório and measurement do today (release 0.5.0): observatório changes of 2026-10-12 and of 0.5.0, eval suites, baselines and measured open items.
sources: docs/concepts/estado-atual-do-hx.md, docs/adr/ADR-0039-observatorio-vive-no-repositorio-do-hx-pausar-continuar-e-apagar-runs.md, docs/spec/SPEC-0013-veracidade-medicao-e-robustez.md, observatorio/src/sources/run-cache.ts
---

# Current state of the observatório and of measurement

Subpage of [Current state of hx](estado-atual-do-hx.md), split off so the main page fits within
the wiki's size limit. Base: the `0.5.0` release (2026-10-20).

## Observatório

- **Observatório, changes from 2026-10-12** (`observatorio/`):
  - **`tool_call` payload**: in a live run it shows as "pending" and completes by itself when the
    next `llm_call` arrives. It only says "could not be recovered" when the agent or the run has
    finished.
  - **Timeline and run detail**:
    - the effort of each call;
    - "⏳ LLM in flight for N s · agent · model";
    - ⏱ on calls above the run's p95 (≥ 10 calls);
    - cost per phase in the Gantt, with the review/implementation ratio.
  - **New alerts**: `revisao_degradada` (review without family independence, with the reset of each
    model that has no quota) and `correcao_sem_progresso` (CORRECT with `changed=0`,
    `escalation_skipped` or two rejections in a row).
  - **The API does not hang on projects with large logs**: per-run summaries and timelines are
    cached (`observatorio/src/sources/run-cache.ts`). An unchanged file is not reread, and a file
    that grows reads only the new bytes. Measured on finance-plan (175 MB of runs) under 2 s
    polling: each endpoint dropped from 3–7 s to 20–60 ms.

- **Observatório, changes in 0.5.0** (2026-10-15…20, `observatorio/tui/`):
  - **Run detail**: an "etapas" tab with one card per stage (start → end time, what failed and
    what the loop fixed, a mark when the stage ran above the project's median), the delegation
    tree of agentic runs, an "agentes" tab (one lane per agent over the run's time, key 9) and a
    "critérios" tab (per-criterion review, key 0).
  - **Runs list**: a mini-trail of the flow per run, grouping by branch/worktree (`B`) and, in
    the right column, a dashboard (tools, agents, skills and failure rates of the last 10 days)
    above the run summary: global with the focus on Projetos, per project on the runs list.
  - **Live screen** (`V`): one card per running run across every project.
  - **Aggregates dashboard** (`A`): per agent, failure rate per skill and project, `p` cycles
    the scope; Gastos lost the `t` toggle and reaches the aggregates only through `A`.
  - **btop panel**: 7-day failure summary on the border; the proxy box shows the hx shim, an
    expired login with `hx proxy login <provedor>` and the accounts from the auth-dir file
    names; the services box lists the local units and the ai-memory DB health; the sessions box
    shows stage, mini-trail and short name.
- **Reading a run** (2026-10-20, run detail):
  - **Context use per call**: hx records `compactAtTokens` (the compaction threshold) and, when
    the model is in `[model_catalog]`, `contextWindow` on every `llm_call`. The "llm" tab shows the
    share of the limit each call used (yellow from 60%, red above 85%; `≈` when an old run has no
    limit and 200k is assumed) and the header shows the run's peak and the agent that hit it.
  - **Tool cards**: in the "tools" tab the selected call becomes a card (status, duration since
    the agent's previous event, arguments as key/value, result with `ERROR:`/`BLOCKED:`
    highlighted); `edit_file` shows a coloured unified diff, `write_file` only additions.
  - **"conversa" tab** (`c`): the run told as a dialogue per agent, built by
    `/api/projects/:p/runs/:id/conversation` from the `llm_call` payloads; model text renders as
    markdown with glamour ([ADR-0047](../adr/ADR-0047-render-model-markdown-in-the-observatorio-tui-with-glamour.md)).
  - **"acessos" tab** (`a`): web sources (per domain, with the calling agent) and the
    authorizations and blocks of the `auto` mode and the permission floor.

## Measurement

- **`observatorio` suite** (Q59, Q61): 6 real cases in `evals/observatorio/` (F1b, F2,
  F3d-3, F4, F6, F5c — API only), each with `repo/`, hidden `oracle/` and `reference/`;
  `hx eval observatorio --check-oracles` proves that the oracle fails at the start and passes on
  the reference. Every attempt records `reviewApproved`/`falseApproval`.
- **The eval gate sees a red test** (Q61, A77) and the **reviewer always gives a verdict**:
  `final_verdict: true` in `.ai/agents/reviewer.md` grants a final turn without tools.
  `hx eval` refuses a case with `reference/` in a room with the `local` backend (A79).
- **Baselines** in `evals/baselines/`: `baseline-observatorio-50b2f1b.json` (3 cases, k=1,
  3/3, 0 false approvals). The k=3 baseline of the 6 cases (Q61.5) is being measured with
  `claude-sonnet-5` (`sonnet-5-5` left CLIProxy on 2026-10-06).
- **Per-skill evals** (`hx eval skills`, RESEARCH-0004): each scenario runs with and without the
  skill in the catalog and on a cheap and a strong model; `tdd` and `conflitos-de-merge` with 3
  scenarios each (`evals/skills/`), oracles proven, first real measurement pending.
  The `smoke` suite is frozen (A71), with `baseline-df34c2d.json` as the reference.
- **Measured open items** (Q62, A80): no trigger fired in 28 real runs; Q26
  cascade, Q29, Q33 and Q46 closed with data; reproduce with
  `python3 evals/tools/gatilhos-q62/medir.py`.
