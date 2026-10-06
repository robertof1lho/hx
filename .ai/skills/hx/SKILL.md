---
name: hx
description: Use hx itself well - pick the development flow for a task, create or change an agent profile, write a skill or a prompt to the hx standard, and observe runs (your own children or a detached run). Use when deciding how a task should run under hx; when adding or editing anything in .ai/agents, .ai/skills or a prompt string; when a run or a child looks stuck, failing or expensive.
---
# hx: how to work with the harness

**What hx is.** A harness that runs model agents on a repository under a sandbox (`ai-jail`),
with deterministic gates before any delivery, an independent reviewer, a trace per run in
`.ai/runs/<id>/events.jsonl`, and a project wiki in `docs/` (ADR-0019). `<run_context>` in your
prompt describes the run you are in; this skill describes the harness around it.

**Default team (always present).** Every project has these profiles, even without `hx init`:

| Profile | Role | Writes code |
|---|---|---|
| `manager` | orchestrator of agentic runs: decomposes, delegates, verifies, commits | no |
| `main` | implements one task end to end in the `implement` workflow | yes |
| `implementer` | one self-contained assignment from a parent | yes |
| `reader` | cheap listings, reads, one allowed command | no |
| `researcher` | one question, repository and web, cited answer | no |
| `reviewer` | independent review and tester: runs the tests, checks each Critério | no |

A project overrides any of them by name in `.ai/agents/` (versioned) or `.agents/` (local),
and adds new ones the same way. Default skills: `hx`, `implementacao`, `planejamento`, `tdd`,
`diagnostico-de-bugs`, `revisao-dois-eixos`, `orquestracao-de-time`, `conflitos-de-merge`,
`pesquisa-com-evidencias`, `modulos-profundos`, `modelo-de-dominio`, `adr`, `wiki`.

## Pick the branch

| You need to… | Open |
|---|---|
| choose how a task runs (workflow, agentic, spec), or delegate well | `skill_open("hx", file="workflows.md")` |
| create or change an agent profile | `skill_open("hx", file="agents.md")` |
| write or edit a skill, a profile body or any prompt string | `skill_open("hx", file="prompts-and-skills.md")` |
| see what a run or a child actually did | `skill_open("hx", file="observability.md")` |

## Rules that hold on every branch

1. **The wiki is the authority.** Read the ADRs and specs the `<wiki>` catalog lists for the
   area before deciding; record new decisions there (`skill_open wiki`), never only in a report.
2. **Every task has one shape**: the TAREFA headings (`Objetivo`, `Contexto`, `Escopo`,
   `Critérios` with `Como se verifica`, `Pronto quando`, `Relatório`).
3. **Evidence over claims.** A criterion is met when a command ran green or a `file:line`
   shows it; a child's report is checked against the trace (`run_inspect`) before you rely on it.
4. **Model-facing text is English; operator-facing output is Brazilian Portuguese.**
