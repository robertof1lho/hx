---
title: Overview and where to start
type: concept
status: current
updated: 2026-10-06
confidence: high
summary: What hx is, the principle that guides every decision and the roadmap for a new session (agent or human); replaces the old HANDOFF.md as the entry point.
sources: docs/spec/SPEC-0001-fiacao-inicial.md, docs/adr/ADR-0015-reescrita-typescript.md, docs/adr/ADR-0014-worktree-dedicado-por-funcionalidade.md, docs/adr/ADR-0019-llm-wiki-como-camada-de-conhecimento-do-projeto.md, docs/concepts/lacunas-e-gatilhos.md, CLAUDE.md, .hx/config.toml
---

# Overview and where to start

This page is the project's entry point. It replaces the old `HANDOFF.md`, removed
on 2026-10-06: the knowledge it carried was split into wiki concept pages (ADR-0019), each
with a source and a date, instead of a single file that went stale.

## What hx is

`hx` is a hand-built agentic harness for software engineering. It was born in Python and was
rewritten in TypeScript on Bun (ADR-0015, done on 2026-09-05; the Python version stayed
frozen at the tag `v0-python`). The principle that guided every decision:

> Few components, clear responsibilities, maximum deterministic validation,
> minimum wasted context, LLM only when it adds value.

In practice: when a choice falls between "more robust, but with more components" and
"simpler, but requiring a trigger to evolve later", the project picks the second
path and **writes down the trigger** instead of building preventively (SPEC-0001 §7 and
[Gaps and triggers](lacunas-e-gatilhos.md)). That is why so many queue items show up as
"only with a trigger".

The owner's decisions about what hx must keep being (general-purpose, easy to use, any
provider, nothing lands without proof) are in the [hx Charter](carta-do-hx.md): every proposed
change is checked against it before it becomes a task.

## Wiki map

| Question | Page |
|---|---|
| Why was a decision made? | the corresponding ADR, listed in `docs/index.md` |
| How did the project get here? | [History of hx](historia-do-hx.md) |
| What works today, with evidence? | [Current state of hx](estado-atual-do-hx.md) |
| What is known not to work or was never tested? | [Known limitations](limitacoes-conhecidas.md) |
| What is left to do? | [Work queue](fila-de-trabalho.md) |
| What does the code not make obvious? | [Non-obvious caveats](cuidados-nao-obvios.md) |
| How do I publish the stable release? | [Publishing a stable release](publicar-uma-release-estavel.md) |

## Where to start (new session)

1. `bun src/cli.ts wiki orient` and `docs/index.md`; open only the pages for the task.
2. Read `AGENTS.md` (project instructions, short on purpose; `CLAUDE.md` imports it and only adds operator rules) and
   [Gaps and triggers](lacunas-e-gatilhos.md).
3. `bun install` and `bun run check` before touching anything.
4. Start CLIProxy (`http://127.0.0.1:8317/v1`, key in `$HX_PROXY_KEY`) and run
   `bun --env-file=.env run src/cli.ts doctor`. Without the proxy, any `hx run` ends in an
   LLM error.
5. **Extension** (agent, skill, hook, worker): these are files in `.ai/` (or `.hx/` in an
   initialized project); there is no need to touch the core.
6. **Core** (`src/kernel/`, `src/orchestrator/`): read the relevant ADR first. Each one
   records the discarded alternatives, which avoids reopening a settled debate.
7. New work in a dedicated worktree (ADR-0014); `main` only receives `--no-ff` merges.

## Where each kind of truth lives

- **Contract and behavior:** the code and the tests. The wiki states the decision and the why.
- **State of a spec:** its `Status:` line and the items with a verifiable criterion.
- **Delivery history:** `git log --first-parent main` (merges per spec item).
- **The repository's reference configuration:** `.hx/config.toml` (the same place where `hx init` writes any project's config).
- **Freshly initialized project:** after `hx init`, `hx onboard` surveys the state of an ongoing project or founds a project from scratch with a short interview ([ADR-0037](../adr/ADR-0037-onboarding-guiado-com-hx-onboard.md)).
