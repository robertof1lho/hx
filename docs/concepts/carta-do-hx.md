---
title: hx Charter
type: concept
status: current
updated: 2026-10-14
confidence: high
summary: The owner's decisions about what hx must keep being, as verifiable items; the yardstick every proposed change (from the news radar, an agent or a person) is checked against before it becomes code.
sources: docs/concepts/visao-geral-e-por-onde-comecar.md, docs/concepts/lacunas-e-gatilhos.md, docs/spec/SPEC-0001-fiacao-inicial.md, docs/adr/ADR-0001-um-unico-loop-de-agente.md, docs/adr/ADR-0003-orquestrador-deterministico.md, docs/adr/ADR-0014-worktree-dedicado-por-funcionalidade.md, docs/adr/ADR-0015-reescrita-typescript.md, docs/adr/ADR-0019-llm-wiki-como-camada-de-conhecimento-do-projeto.md, docs/adr/ADR-0024-modo-de-permissao-auto-agentes-decidem-dentro-do-jail-e-de-um-piso-deterministico.md, docs/adr/ADR-0026-piso-embutido-de-perfis-e-skills-e-padrao-de-repositorio-do-hx-init.md, docs/adr/ADR-0027-executavel-para-windows-alem-de-linux.md, docs/adr/ADR-0030-juizes-nunca-caem-na-familia-do-implementador.md, docs/adr/ADR-0031-revisao-inconclusiva-nao-aprova-e-turno-final-sem-ferramentas-no-limite.md, docs/adr/ADR-0043-revisao-por-criterio-rodadas-por-progresso-e-painel-de-juizes.md
---

# hx Charter

The Charter gathers in one place the owner's decisions about **what hx is and must keep
being**. It does not describe how the code works (ADRs and specs do that); it states what no
change may break.

## What it is for

- **Yardstick for proposals.** Every proposed change to hx — from the news radar, an agent or a
  person — is compared with each item below before it becomes a task. The assessment names the
  items the proposal respects, touches or contradicts.
- **Contradicting is allowed, but never automatic.** A proposal that contradicts an item only
  moves forward as a **Charter change request**, decided by the owner. It is never implemented
  "inside" another task.
- **Only the owner changes the Charter.** Agents propose; a change lands through a commit the
  owner reviews, with the date and the reason in [History](#history).

Each item has a stable id (`C1`, `C2`…), the rule, the reason and how it is checked. Ids are
never reused: a retired item stays in the history.

## Product

- **C1 — General-purpose.** hx serves projects of any kind, language and size, not one use case
  of the owner. *Why:* hx was born to move from a closed harness owned by someone else to an own,
  general-purpose one (SPEC-0001). *Check:* no rule, prompt or default assumes a stack, a
  framework or a specific project; what is specific comes from the project (`.hx/config.toml`,
  `.ai/`), detected or declared.
- **C2 — Easy for people who are not the owner.** From download to the first `hx run` in a few
  commands (`hx init`, `hx setup`, `hx doctor`), with messages that say what is missing and how to
  fix it. *Check:* a new proposal adds no mandatory setup step; every new error names the config
  key or command that solves it.
- **C3 — Any model provider.** hx talks to any OpenAI-compatible endpoint with tool calling; no
  provider, proxy or subscription is required. *Check:* the happy path works with only
  `[llm] base_url`, `api_key_env` and two models.
- **C4 — What is public does not expose the owner's setup.** The binary, the `hx-releases`
  README, user-facing messages and generated defaults do not name the owner's tools, accounts
  or machines. *Check:* `hx help`, `hx doctor` and the README name none of the owner's tools; the
  owner's defaults live in the owner's config, not in the product. (Decision of 2026-10-13.)
- **C5 — Safe, switchable defaults.** Anything new and optional ships off, or with the most
  conservative default, and turns on through a config key. *Check:* without the new key, behavior
  and `hx init` output are what they were.

## Architecture

- **C6 — The principle.** "Few components, clear responsibilities, as much deterministic
  validation as possible, as little wasted context as possible, an LLM only where it adds value."
  Between "more robust with one more component" and "simpler with a trigger to evolve later", the
  second wins, and the trigger is recorded in [Gaps and triggers](lacunas-e-gatilhos.md).
- **C7 — One loop, profiles as data.** A single agent loop; new agent behavior comes from a
  profile, skill or prompt, not from another loop (ADR-0001).
- **C8 — Orchestration is code.** Phases, gates, merges and decisions a script makes without
  error are deterministic code, not a model (ADR-0003). *Check:* the proposal does not replace a
  deterministic check with an LLM judgment.
- **C9 — Zero runtime dependencies in the core.** Bun covers TS, tests, spawn and fetch;
  `ink`+`react` are the TUI exception. A new dependency needs an ADR (ADR-0015, `AGENTS.md`).
- **C10 — One portable binary.** Linux x64/ARM64 and Windows x64, with no Bun, Node or Go on the
  user's machine (ADR-0027). What is not part of the product (the radar, the owner's scripts)
  stays out of the binary.

## Quality and safety

- **C11 — Nothing lands without proof.** A change only reaches `main` with every test, lint and
  typecheck green **and** approval from the judges and reviewers. An inconclusive review does
  not approve (ADR-0031, ADR-0043). (Decision of 2026-10-13 for automatic integration.)
- **C12 — Independent judges.** A judge never uses the implementer's model. Preferring another
  model family is the default (`family_guard = "prefer"`); the owner may choose the `model` mode,
  where the judge's order follows its chain and a same-family judge is marked and gets the panel
  of another family (ADR-0030, ADR-0043).
- **C13 — Deterministic safety floor.** Agents do not push to `main`, force push, or touch
  secrets or anything outside the project; protected paths (`docs/adr/**`, config) need
  authority (ADR-0024). New automation goes through the floor, not around it.
- **C14 — Isolated work.** New functionality runs in a dedicated worktree and reaches `main`
  through a `--no-ff` merge (ADR-0014).

## Autonomy

- **C15 — No human in the middle of the work.** Inside a task, agents decide, record and move on;
  the barrier is the jail and the floor, not an approval request (ADR-0024).
- **C16 — The owner sets the direction, not the steps.** The owner approves what comes in (radar
  proposals, Charter changes) and what is irreversible outside the repository (publishing to
  npm, which needs the owner's 2FA). Everything else — implementing, reviewing, integrating — is
  automatic. (Decisions of 2026-10-13/14.)

## Agents, prompts and language

- **C17 — Agents get only the task.** A prompt says what to do and under which rules; it does not
  tell the agent it is inside a harness nor how hx works inside. (Decision of 2026-10-13.)
- **C18 — English everywhere, Portuguese only in the final answer.** Prompts, tasks and the wiki
  (`docs/`) are written in English; only the final reply of each interaction with the owner is in
  Portuguese. (Decision of 2026-10-14; previously the wiki was Brazilian Portuguese.)
- **C19 — Knowledge lives in the wiki.** Project decisions and knowledge go to `docs/` through
  `hx wiki`, with sources; nothing important lives only in a conversation (ADR-0019).

## Observability

- **C20 — The observatório is a trace, and a TUI.** It shows runs, VMs and the proxy; it does not
  become a session manager nor get a web frontend (owner's decisions).

## History

| Date | Change | Reason |
|---|---|---|
| 2026-10-14 | Initial draft (C1–C20) | Yardstick for the news radar and for the automatic evolution of hx |
| 2026-10-14 | C18: wiki in English, only the final answer in Portuguese | Owner's decision |
| 2026-10-14 | Approved by the owner (C1–C20) | Becomes the yardstick of the news radar |
| 2026-10-14 | C12: `model` mode (Claude-first judges) | Owner's decision: only the Claude subscription in use |

## Contradictions

- **C3 × the owner's defaults.** `hx init` without flags still points at the owner's local
  endpoint and models. C3 is met through the `hx init`/`hx setup` flags (0.4.0); a truly neutral
  default is a recorded trigger: the first complaint from someone who is not the owner.
