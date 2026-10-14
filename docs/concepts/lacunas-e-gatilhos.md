---
title: Gaps and triggers
type: concept
status: current
updated: 2026-10-14
confidence: medium
summary: hx architecture gaps that have already closed, the ones still open with the trigger that reopens them, and the phases (6 to 9) that closed each one; the old gaps ROADMAP.
sources: docs/adr/ADR-0007-compactacao-de-contexto.md, docs/adr/ADR-0008-hooks-interceptivos.md, docs/adr/ADR-0009-abstracao-de-operacoes.md, docs/adr/ADR-0011-observabilidade-via-langfuse.md, docs/adr/ADR-0012-modo-interativo-tui.md, docs/adr/ADR-0015-reescrita-typescript.md, docs/spec/SPEC-0010-pilha-cc-hx-observabilidade.md, docs/spec/SPEC-0011-workers-declarativos-e-delegacao-segura.md, docs/spec/SPEC-0012-contrato-de-design-web.md, docs/spec/SPEC-0013-veracidade-medicao-e-robustez.md, docs/research/RESEARCH-0003-arquitetura-decode-vs-hx.md
---

# Gaps and triggers

Living record of hx's architecture gaps: what closed, what remains open and what would
reopen each item. Until 2026-10-06 it was the roadmap of known gaps in `docs/spec/`. Origin
of the gaps: the comparison with Pi (pi.dev), with the course "Building a Coding Agent From
Scratch" (decodingai.com, Paul Iusztin; see RESEARCH-0003) and, on 2026-09-04, with open
source multi-provider orchestration CLIs (claude-code-router, Conductor/Microsoft, CLI Agent
Orchestrator/AWS, goose).

This page does not repeat the other two living lists:

- what is left to do, in order, and the conditional items with the most recent measurement (Q36,
  Q41, Q35, Q46, MCP client/LSP) are in the [Work queue](fila-de-trabalho.md);
- what hx is known not to do or has only tested in simulation (container without strong isolation,
  workers only with `runtime = "model"`, network in the jail) is in
  [Known limitations](limitacoes-conhecidas.md).

## Closed

| Gap | How it was closed | Where |
|---|---|---|
| No context compaction | Deterministic trigger + LLM summary at a turn boundary | ADR-0007 |
| No interceptive hooks | `HookRegistry` (filter + gate), `.ai/hooks/*.ts` | ADR-0008 |
| Tools tied to the local filesystem | `Operations` (local/SSH/container/jail) | ADR-0009 |
| No external observability of cost/usage | Optional Langfuse exporter, an `EventLog` plugin | ADR-0011 |
| No steering (a human cannot intervene in a running execution) | Clean Ctrl+C + steering queue in the TUI | ADR-0012 |
| Memory served via MCP | Phase 6d: opt-in exporter to `ai-memory` and search/handoff tools, with an event allowlist and tool I/O off by default | SPEC-0010 §4.4, F20–F27 |
| Durable execution / resume after a crash | `hx resume <runId>` resumes at the phase boundary; headless SIGINT/SIGTERM end `halted_user` with a report and a seal; resume checks root and HEAD. Validated with a real proxy | SPEC-0013 Q24, §12.1, §8.1 |
| Regression suite for the harness itself (Decode lesson 7) | `hx eval` with hidden oracles, k attempts, A×B comparator; baselines in `evals/baselines/` | SPEC-0013 Q11, Q59 |

## Open — long term

No short-term gap is open. The long-term ones require a real change of scope:

| Gap | Source | Trigger to tackle it |
|---|---|---|
| **Session replay for evaluation** | Decode lesson 8 | Durable execution already exists; what is missing is an evaluation case that `hx eval` does not cover |
| **LSP as a read-only tool** (`hover`, definition, references, symbols) | Decode lessons 4/5 | G2 in the [Work queue](fila-de-trabalho.md). Requires a JSON-RPC/stdio client, a process by `argv`, per-project opt-in and the sandbox preserved; the first delivery excludes rename, code actions and `workspace/executeCommand` |
| **Isolation stronger than a container** (gVisor/microVM) in the `operations` backend | ADR-0009, "Run Coding Agents Safely" | `container` proving insufficient against real adversarial use |
| **Merge conflicts resolved by an agent** during automatic integration | ADR-0044 | Today a conflict aborts the merge and reports `integration_conflict`. Revisit when `integration_conflict` shows up in more than one run in ten integrations, or the owner resolves the same kind of conflict by hand twice |

## Phases that closed gaps

The "Phases 6+" queue (context hygiene, MCP, plugins, memory) waited for the TypeScript rewrite
(ADR-0015, SPEC-0005..0009) to reach parity; Phases 1–5 were merged on
2026-09-05 and the Python version stayed at the tag `v0-python`.

| Phase | Spec | Delivery | State |
|---|---|---|---|
| 6a–6d | SPEC-0010 | `src/workflows/` (registry + runner, `implement`), hand-written MCP server with a session cap, `backend = "jail"` via ai-jail, `ai-memory` exporter | implemented |
| 7a–7d | SPEC-0011 | declarative workers: per-project policy (`.hx/workers.toml`), per-task grants, typed mediation, MCP delegation always in ai-jail; capability = `vanilla ∩ projeto ∩ grant` | implemented on 2026-10-01 (F28–F37) |
| 8a.1–8a.3 | SPEC-0012 | optional web design contract (`<projeto>/.ai/design.md`), `--ui`, review checklist | implemented on 2026-10-01; 8a.4 in the queue |
| 9 (waves 1–6 + audit) | SPEC-0013 | truthfulness, measurement (`hx eval`), robustness, resume, P3 backlog, wiki × memory × jail | merged; detailed state in SPEC-0013 §12 |

The stack's external projects, all MIT and opt-in, none as a build dependency:
[`ai-jail`](https://github.com/akitaonrails/ai-jail) and
[`ai-memory`](https://github.com/akitaonrails/ai-memory). Subscription monitoring belongs to
Omarchy and is out of scope.

## Deliberations of 2026-09-04/05 (origin of SPEC-0010)

Direction: hx and Claude Code coexist (Claude Code's TUI is not pluggable). SPEC-0010 is
the implementable form of that deliberation.

| Item | Outcome |
|---|---|
| Claude Code orchestrates; hx executes multi-provider via MCP (`hx_start`/`hx_status`/`hx_wait`) | implemented (6b, ADR-0025); hard cost and time caps turned back on in `[budget_agentic]` (debt #6) |
| hx TUI as observability (`ControlCenter`) | became the observatório that reads the runs' `events.jsonl`, without Langfuse |
| WIP Control Center (branch `wip/control-center`) and TUI with live `claude -p` (debts #3/#4) | will not be built (decision of 2026-10-03; see [Work queue](fila-de-trabalho.md), "Out of scope") |
| Workers with `runtime: claude_agent`/`claude_api` | refused by design (see [Known limitations](limitacoes-conhecidas.md)) |

## Out of scope, with no defined trigger

- An own presentation layer (web/mobile): the CLI and the TUI are enough while usage is individual.
- Modal or another paid sandbox-as-a-service: SSH to a free-tier VPS already covers cheap remote
  execution (SPEC-0001 §11).
