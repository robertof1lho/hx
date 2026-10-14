# SPEC-0001 — Initial wiring of the `hx` harness

- **Status:** implemented (phase 1)
- **Date:** 2026-08-30
- **Scope:** the minimum needed to run a development task end to end, with sub-agents,
  skills and an agentic workflow already *wired* — even if shallow.

---

## 1. Goal

Move away from Claude Code (a closed harness, great, but someone else's) to a harness of our
own that is general-purpose, without rebuilding Claude Code. This spec covers the **tracer
bullet**: a thin vertical slice that crosses every layer and passes the tests, so that each
layer can grow later without a redesign.

### Acceptance criteria (verifiable)

| # | Criterion | How to verify |
|---|---|---|
| A1 | A task runs end to end without intervention | `hx run "..."` returns `outcome=completed` |
| A2 | The flow is deterministic, not decided by the LLM | `orchestrator/machine.py` does not consult an LLM to transition |
| A3 | Deterministic validation runs before any reviewer LLM | order of the states; `test_end_to_end_fake_llm.py` |
| A4 | The budget cuts the run | `test_orcamento_estoura_e_a_execucao_para_sem_gastar_mais` |
| A5 | A sub-agent runs with isolated context and reduced tools | `ToolRegistry.subset` + `Budget.child` |
| A6 | Skills cost no tokens until they are opened | `test_catalogo_expoe_apenas_nome_e_descricao` |
| A7 | The reviewer uses a model from a different family than the coder | `test_ciclo_completo...` checks `models_used` |
| A8 | The whole core is testable without network and without an API key | `pytest` passes offline (15 tests) |
| A9 | The harness validates itself | `hx check` green on its own repository |

### Out of scope in this phase (on purpose)

Postgres, long-term memory, embeddings, OTel/Langfuse tracing, job queue, parallel
execution, web UI, container sandbox, MCP. Each one has a trigger defined in §7. Building
any of them now is complexity without demand.

---

## 2. Structural decisions

The three that define the shape of everything else:

**D1 — There is ONE agent loop.** `kernel/loop.py` is the only place where an LLM talks to
tools. Main agent, researcher and reviewer are the same code running with different
profiles. There is no hierarchy of agent classes.

**D2 — Agent, skill and tool are DATA, not code.** An agent is a `.md` with frontmatter in
`.ai/agents/`. A skill is a `SKILL.md` in `.ai/skills/`. Adding either one does not require
touching Python. This is what makes the harness general-purpose: it knows nothing about the
task's domain.

**D3 — The orchestrator is code, not an LLM.** No model decides the next state, when to
stop, when to escalate or when the budget ran out. Models are called inside the states;
never between them.

---

## 3. Wiring architecture

```
                       hx run "tarefa"
                              │
                    ┌─────────▼──────────┐
                    │   Orchestrator     │  máquina de estados (código puro)
                    │  IMPLEMENT →       │  budgets · retries · escalonamento
                    │  VALIDATE →        │  checkpoint · relatório
                    │  CORRECT ↺ →       │
                    │  REVIEW → DONE     │
                    └──┬──────────────┬──┘
                       │              │
              ┌────────▼────────┐  ┌──▼──────────────────┐
              │   AgentLoop     │  │  ValidationGates    │
              │ (o único loop)  │  │ sintaxe→lint→tipos  │
              └────┬───────┬────┘  │ →testes  (custo ~0) │
                   │       │       └─────────────────────┘
        ┌──────────▼──┐ ┌──▼───────────┐
        │ ToolRegistry│ │  LLMClient   │──> LiteLLM ──> qualquer provedor
        │ least priv. │ │ Usage/custo  │
        └──────┬──────┘ └──────────────┘
               │
    ┌──────────┼───────────┬────────────┬──────────┐
    ▼          ▼           ▼            ▼          ▼
 arquivo    busca       shell        notas    delegate ──┐
 (sandbox) (grep/glob) (allowlist) (scratchpad)          │
                                    skill_open           │
                                         │               │
                                 ┌───────▼──────┐  ┌─────▼──────────┐
                                 │ .ai/skills/  │  │ .ai/agents/    │
                                 │  */SKILL.md  │  │  *.md (perfis) │
                                 └──────────────┘  └────────────────┘
                                          ↑              ↑
                                  divulgação        sub-agente = mesmo
                                  progressiva       loop, orçamento menor,
                                                    contexto isolado
```

Data flow of a run: everything in `.ai/runs/<run_id>/` — `events.jsonl` (trace),
`state.json` (checkpoint), `NOTES.md` (scratchpad), `report.json` (summary with cost).

---

## 4. Components

| Component | File | Responsibility | State | Cost |
|---|---|---|---|---|
| Orchestrator | `orchestrator/machine.py` | State machine, correction, escalation, report | `RunState` on disk | $0 |
| AgentLoop | `kernel/loop.py` | LLM ↔ tools until a response with no tool call | messages (ephemeral) | tokens |
| Budget/Spend | `kernel/budget.py` | Ceilings and circuit breaker | counters | $0 |
| LLMClient | `kernel/llm.py` | The only door to models; accounts for usage and cost | none | tokens |
| EventLog | `kernel/events.py` | Append-only JSONL trace | file | $0 |
| ToolRegistry | `tools/__init__.py` | Schemas, dispatch, *least privilege* via `subset()` | none | $0 |
| Skills | `skills/loader.py` | Cheap catalog + `skill_open` on demand | files | ~15 tok/skill |
| Profiles | `subagents/profiles.py` | Agent as a `.md` file | files | $0 |
| Delegate | `tools/subagent.py` | Sub-agent with child budget and depth limit | none | tokens |
| Gates | `validation/gates.py` | Deterministic gates, stops at the first error | none | ~$0 |
| Config | `config.py` | `config.toml` read once | immutable | $0 |

---

## 5. The cycle of a task

```
hx run "adicionar endpoint GET /users/{id}"
 │
 ├─ IMPLEMENT   agente principal: grep → read_file → skill_open? → write/edit → run_command
 ├─ VALIDATE    sintaxe → lint → tipos → testes        (para no primeiro que falhar)
 ├─ CORRECT     ↺ até max_correction_loops, recebendo a saída EXATA do portão que falhou
 │              └─ esgotou? escala para models.strong uma vez, zera o contador
 ├─ REVIEW      revisor de outra família olha `git diff` — só o que máquina não verifica
 │              └─ REPROVADO? volta para CORRECT
 └─ DONE        report.json: outcome, loops, gasto, portões
```

**Operational rules written into code:**

- *When to delegate:* only broad reading (`researcher`) and independent review (`reviewer`).
  Writing is single-threaded — the main agent is the only one that writes.
- *When to stop:* green gates + approving reviewer. "Good enough" is the criterion.
- *How to avoid an infinite loop:* `max_correction_loops`, `max_iterations` per profile,
  `max_subagent_depth`, and `Spend.check()` before each expensive call.
- *How to handle failure:* the gate's output comes back as a correction instruction. A tool
  error comes back to the model as text, never as an exception that brings down the loop.
- *Rollback:* the task runs on a branch; undoing is `git reset --hard`.

---

## 6. Extension interfaces (what makes it "general-purpose")

**New agent** — create `<projeto>/.ai/agents/dba.md`:
```markdown
---
name: dba
description: Analisa esquemas e migrações. Somente leitura.
tools: read_file, grep, find_files
max_iterations: 12
---
Você é um DBA revisor. ...
```
It already shows up in `delegate` on the next run. Zero lines of Python.

**New skill** — create `<projeto>/.ai/skills/migracao/SKILL.md` with `name` and `description` in
the frontmatter. It enters the catalog costing ~15 tokens; the body is only read if the agent
calls `skill_open`. This is the progressive disclosure mechanism.

**New tool** — one function + one `Tool(...)` in the registry. Contract: it receives
JSON-serializable kwargs, returns `str`, and **an error is return text, not an exception**.

**New gate** — a `[[validation.gates]]` block in `config.toml`. Order from cheapest to most
expensive; the run stops at the first one that fails.

---

## 7. Triggers for the next phase

Do not build before the trigger fires.

| Build | Only when |
|---|---|
| Context compaction | a real run exceeds `max_tokens` |
| Markdown memory (`<projeto>/.ai/memory/`; today `ai-memory`, ADR-0021) | the same error is corrected in 3 different tasks |
| PostgreSQL + pgvector | text search over memory becomes insufficient, or >1 worker |
| SKIP LOCKED queue | tasks need to run in parallel or resume after a crash |
| Langfuse/Phoenix | `events.jsonl` stops being enough to debug cost |
| Container sandbox | the harness runs untrusted code |
| MCP | third-party tools are needed (then Akita's `ai-memory` comes in as a server) |

---

## 8. Known risks

| Risk | Mitigation in this phase | Future mitigation |
|---|---|---|
| Agent runs a destructive command | prefix allowlist in `config.toml`; explicit `--yolo` | disposable container |
| Runaway cost | circuit breaker before each call; child budget for sub-agents | spend limit in LiteLLM |
| Reviewer with self-preference bias | `models.reviewer` must be from another family | rubric + human sampling |
| Context silently overflowing | `max_iterations` and `max_tokens` cut it | compaction that preserves decisions |
| `AGENTS.md` grows and gets ignored | ~100-line ceiling declared in the file itself | move detail into skills |
| Sub-agent returns noise | profile requires a response of ≤ ~40 lines; only the final text comes back | evaluation of the summary |

---

## Annex A — Routing between open-weights and the Claude subscription

Two sources of capacity, with different scarce resources. The profile declares which one to
use through the `runtime` field; the orchestrator knows nothing about models. See ADR-0004.

### Recommended policy

| Role | `runtime` | Model | Volume | Why |
|---|---|---|---|---|
| `main` (implement/correct) | `model` | GLM-5.2 / DeepSeek V4 | high — 80% of calls | this is where the volume lives; paying per token is cheap and does not touch the quota |
| escalation | `model` | DeepSeek V4 Pro | rare | only when the correction loops run out |
| `researcher` | `model` | GLM-5.2 | medium | broad reading is cheap; not worth spending quota on |
| `reviewer` | `claude_agent` | subscription | low — 1-2 per task | judgment is where quality pays off; low volume fits in the quota |
| spec/plan of a large task | `claude_agent` | subscription | rare | a decision that is expensive to get wrong |

The cross-family reviewer rule comes for free: an open-weights coder (Chinese family) + a
Claude reviewer are distinct families, so the self-preference bias does not apply.

### Two budgets, not one

```
max_usd                 → caminho LiteLLM.  Estoura = você pagou demais.
max_subscription_calls  → caminho claude -p. Estoura = você ficou sem Claude Code
                          interativo, porque a cota é a mesma.
```

The `total_cost_usd` reported by `claude -p --output-format json` is the client's estimate
and, on the subscription, it is not an invoice. The harness records it in
`spend.usd_equivalent` as an order-of-magnitude reference and keeps it out of `max_usd`.

### Operational cautions

- **Never `--bare` on the subscription path.** Bare mode does not read OAuth or the keychain
  and requires `ANTHROPIC_API_KEY` — it silently turns into per-token billing.
- **Permissions are two surfaces.** `model` profiles use our `ToolRegistry.subset()`;
  `claude_agent` profiles use Claude Code's `--allowedTools`. Keep both restricted.
- **Without `--bare`, a `-p` runs hooks and connects the repository's MCP servers**, even in
  a folder never trusted, and without a trust dialog. Only point the harness at repositories
  you trust.
- **The 2026-06-15 pause may be reverted.** If the separate credit comes back, switch
  `runtime: claude_agent` to `claude_api` and the savings are in dollars again. One field.
