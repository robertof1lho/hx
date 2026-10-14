# SPEC-0010 — CC + hx stack: the harness as an engine of delegable workflows

- **Status:** implemented — 6a–6d merged (PRs #3–#9; 6d in `09a277f`); status corrected on 2026-10-01
- **Date:** 2026-09-05
- **Depends on:** SPEC-0005..0009 (complete TS rewrite, `main` `8d6f9b5`), ADR-0006 (agentic mode), ADR-0008 (hooks), ADR-0009 (operations), ADR-0011 (observability).
- **Origin:** the 2026-09-04 deliberation on Claude Code + hx orchestration (deliberation + benchmarks; removed on 2026-10-06; it is in the git history: `git log --all -- docs/superpowers`) and the 2026-09-04/05 sessions.
- **Opens:** the "Phases 6+" queue of [Gaps and triggers](../concepts/lacunas-e-gatilhos.md).
- **Role:** this spec is a **4-phase charter** (6a/6b/6c/6d), as ADR-0015 was
  for the rewrite. Each phase becomes its own implementation plan and its own
  SDD execution. It is not meant to be implemented in a single step.
- **External projects the stack uses:** [`ai-jail`](https://github.com/akitaonrails/ai-jail)
  (sandbox) and [`ai-memory`](https://github.com/akitaonrails/ai-memory) (memory +
  handoff). Both MIT and external Rust binaries — neither becomes a build dependency of
  `hx`. Subscription monitoring is Omarchy's responsibility and stays outside
  this stack.

---

## 1. Goal

Stop choosing between "Claude Code" and "`hx`" and **use both in the role where
each one is best**:

- **Claude Code** is the front end: TUI, native subagents, skills, hooks, plan mode,
  memory. None of this can be copied — the binary is closed (see §5.2 of the origin doc).
- **`hx`** is the governed execution engine: flows with **deterministic steps**,
  hard spending ceiling, validation gates, intercepting hooks, multi-provider
  via CLIProxy, auditable log per run.

Claude Code drives; when the work has a known shape and deserves to run without
supervision with a budget and gates, it **delegates to `hx`** and gets back a
verdict + artifacts. Monitoring the **subscription quota** is Omarchy's responsibility,
outside this stack. `ai-jail` closes the perimeter.

### The division of labor

| Responsibility | Stays with |
|---|---|
| High-level reasoning, deciding *when* and *what* to delegate | Claude Code |
| File editing and exploration in the main flow | Claude Code (native tools) |
| Execution of a flow with fixed phases and verifiable transitions | `hx` (workflow registry) |
| Hard spending ceiling, gates, hooks, model choice per phase | `hx` |
| Subscription quota (5h/7d/month, reset) | Omarchy, outside this stack |
| Process sandbox perimeter | `ai-jail`, at launch |
| Durable memory and typed handoff between agents/providers | `ai-memory` (MCP + HTTP), outside `hx` |
| Working memory of ONE run (scratchpad) | `note_append` → `NOTES.md`, already exists |
| Observability stitched into one terminal | `hx`'s `ControlCenter` |

### What this spec **is not**

- It does **not** build the Anthropic shim. It is infrastructure (a format translator), it has
  ready-made options (`claude-code-router`), and it is not `hx` code. The spec documents the
  wiring and the risk; §7.1.
- It does **not** move the `hx` TUI into Claude Code — impossible (§5.2 of the origin
  doc). The `ControlCenter` runs **alongside**, in another terminal.
- It does **not** replace `runAgentic()` nor the interactive mode. Both remain.
- It does **not** implement the 11 workflows cataloged in §5. v1 delivers the engine and
  three workflows; the rest is a catalog proving that the engine works.
- It does **not** build a memory system. `ai-memory` is the store; `hx` only publishes
  observations and consumes handoffs (§3 D9). This **closes** the ROADMAP's long-term gap
  *"Memory served via MCP"* — and closes it **without** the Postgres/pgvector that
  item assumed, because `ai-memory` is markdown + SQLite/FTS5.

---

## 2. Stack architecture

```
┌──────────────────────────────────────────────────────────────────────┐
│  ai-jail  (bubblewrap + Landlock + seccomp; $HOME privado, rede off)   │
│                                                                        │
│   ┌────────────────────────────────────────────────────────────────┐  │
│   │  Claude Code                                                     │  │
│   │  TUI · Task/subagents · skills · hooks · plan mode               │  │
│   │     │                     │                    │                 │  │
│   │     │ modelos             │ tools MCP (stdio)  │ MCP + hooks      │  │
│   │     ▼                     ▼                    ▼                 │  │
│   │  ANTHROPIC_BASE_URL   hx__implement       memory_search           │  │
│   │     │                 hx__fix_failing_… handoff_create/claim      │  │
│   │     │                 hx__agentic  …         │                    │  │
│   └─────┼───────────────────────┼────────────────┼──────────────────┘  │
│         │                       │                │                      │
│         ▼                       ▼                │                      │
│   ┌───────────┐        ┌────────────────────┐    │                      │
│   │  shim     │ Anth⇄  │ hx mcp (JSON-RPC)   │    │                      │
│   │  (infra)  │ OpenAI │  runWorkflow(...)   │    │                      │
│   └─────┬─────┘        │  budget·gates·hooks │    │                      │
│         │              │  EventLog→.ai/runs/ │    │                      │
│         │              └───┬────────────┬────┘    │                      │
│         │        LLMClient │            │ Memory  │                      │
│         │         (OpenAI) │            │Exporter │                      │
└─────────┼──────────────────┼────────────┼─────────┼──────────────────────┘
          │                  │            │         │
          └────────┬─────────┘            └────┬────┘
                   ▼                           ▼
  ┌────────────────────────────────┐  ┌──────────────────────────────┐
  │  containers                     │  │  ai-memory  (MCP + HTTP)      │
  │  ┌───────────┐                  │  │   wiki/*.md  +  SQLite/FTS5   │
  │  │ CLIProxy  │                  │  │   observations · handoffs      │
  │  │  :8317    │                  │  │   entities · typed edges       │
  │  └────┬─────┘                  │  │   git-backed, zero-LLM default │
  │       │ volume de creds         │  └──────────────────────────────┘
  └───────┼────────────────────────┘
          ▼
  assinaturas Claude / ChatGPT / Gemini

  Omarchy ── monitora cotas de assinatura (fora desta pilha)
  ControlCenter (outro terminal) ── lê .ai/runs/
```

**The two arrows that matter for the handoff:** Claude Code talks to `ai-memory`
via MCP (tools) and via lifecycle hooks — its own configuration, zero `hx`
code. `hx` talks through the `MemoryExporter` (an `EventSubscriber`, §3 D9) and through memory
tools in the `ToolRegistry`. Both sides write to the same store, scoped by the
same project — that is what makes the delegation carry context instead of just a
string.

### Boundaries — what is `hx` code and what is not

| Component | Is it `hx` code? | Phase |
|---|---|---|
| `src/workflows/` — registry + generic runner | **yes** | 6a |
| `src/mcp/` — JSON-RPC/stdio server | **yes** | 6b |
| `operations.backend = "jail"` (optional) | **yes, small** | 6c |
| `src/memory/` — `MemoryExporter` + memory tools | **yes** | 6d |
| Anthropic shim | no — infra, off-the-shelf | — |
| `ai-jail` at launch | no — CLI wrapper | — |
| `ai-memory` (server, wiki, index, MCP for CC) | no — external binary | — |

---

## 3. Deliberation — decisions and alternatives considered

This section exists because the stack has six points where the obvious choice is the wrong one.

### D1. MCP without an SDK — protocol by hand

**Tension:** the project's T1 is *zero runtime dependencies in the core*, kept for 5
phases. `@modelcontextprotocol/sdk` is a large dependency.

**Decision: implement the protocol by hand.** MCP is JSON-RPC 2.0 over stdio; the
surface `hx` needs is tiny — `initialize`, `tools/list`,
`tools/call`, and `notifications/progress`. No resources, no prompts, no sampling.
Bun already has everything (stdin/stdout, JSON). Estimate: ~250 lines.

| Alternative | Why not |
|---|---|
| `@modelcontextprotocol/sdk` as an `optionalDependency` (the `react`/`ink` pattern) | Disproportionate weight for 4 methods. `hx` already writes its own OpenAI client instead of using the `openai` package — same principle, same precedent. |
| HTTP/SSE transport instead of stdio | stdio is the default of `claude mcp add`, opens no port, and the process lifecycle is managed by the client. HTTP would only make sense for a remote `hx` — out of scope. |

**Cost if wrong:** protocol drift when MCP evolves. Mitigation: pin
`protocolVersion` in the `initialize` response and have a conformance test that
exercises the full handshake against recorded bytes.

### D2. One tool per workflow, generated by the registry

**Decision:** `tools/list` enumerates the registry and returns **one tool per workflow**
(`hx__implement`, `hx__fix_failing_tests`, …), with `description` coming from
`Workflow.describe` and `inputSchema` coming from `Workflow.input`.

Discarded alternative: a generic tool `delegate_workflow(name, input)`. Simpler
to implement, but the model then has to guess workflow names from
a catalog description, and loses the per-workflow schema. Good per-tool descriptions
are what make Claude Code pick the right tool.

**Consequence that matters:** adding a workflow **does not touch the MCP server**.
Dropping the file in the registry already publishes it as a tool.

### D3. Spending ceiling **per session**, not only per run — the real hole in delegation

This is the most important finding of the previous deliberation and it was not addressed.

Today `[budget]`/`[budget_agentic]` are **per run**. One `Orchestrator` per tool
call (D6) means each delegation has its own ceiling — but Claude Code can
call the tool **50 times**, and nothing adds up. On its side, each call is opaque: it does not
see cost, tokens or duration.

**Decision:** the MCP server keeps a **process accumulator** and a new section:

```toml
[mcp]
max_session_usd     = 5.0    # 0 = desligado
max_session_tokens  = 0
max_workflow_calls  = 40     # quantas delegações por processo do servidor
```

Crossing an enabled ceiling makes `tools/call` **return an error without running** — an
explicit message that the session hit the ceiling and how to re-enable it. The accumulator adds up the
`spend` of each finished workflow.

This also closes **debt #6** (`[budget_agentic]` with hard ceilings disabled)
at the right layer: per-run stays permissive for interactive use; per-session is
what protects autonomous delegation.

### D4. Workflow authoring: static built-in + dynamic project

The stated goal is *"that it be easy to create a new state machine module"*.

**Decision: both paths.**

- **Built-ins** (`src/workflows/*.ts`) — statically imported in
  `src/workflows/registry.ts`. Typed, no dynamic import, one line to
  register.
- **From the project** (`.ai/workflows/*.ts`) — loaded by dynamic import at
  startup, exactly as `loadHooks` already does with `.ai/hooks/*`. Same trust
  model (project code runs with full privilege; `[workflows] enabled`
  turns it off), same mechanics, existing precedent.

It is the project path that serves the goal: you write a workflow in **your**
repository, without touching `hx` code, and it shows up as an MCP tool.

### D5. State machine in TS, not in YAML

**Decision:** a workflow is a **TypeScript module** — data + small functions.

Discarded alternative (for now): a declarative YAML DSL, Conductor style. The
`next()` almost always needs a real predicate (`st.corrections >= budget.maxCorrectionLoops`),
TS provides typing, and the existing test harness with `FakeLLM` (`e2e-fake-llm.test.ts`)
generalizes directly. A YAML layer can be built **on top** of this later, if
you catch yourself writing 20 nearly identical workflows. It matches the project's ethos:
code where code is clearer.

### D6. One `Orchestrator` per `tools/call`

Each delegation is a **new run**: its own `runId`, `runDir`, `Spend`, `EventLog` —
just like an `hx run` today. No shared state between delegations. Concurrent
calls from Claude Code do not step on each other. The session accumulator (D3) lives **above**,
in the server, not in the `Orchestrator`.

### D7. `ai-jail` is a process perimeter, not a tool backend

`ai-jail` is a CLI wrapper (bubblewrap + Landlock + seccomp on Linux). There are two
places where it could come in:

**Main decision: wrap the whole process, zero code cost.** The
`.mcp.json` points to `ai-jail … -- hx mcp` instead of `hx mcp`. Everything the
MCP server runs — workflows, tools, shells — is already born inside the sandbox. It protects
**all** escape paths, not just `run_command`.

**Secondary, optional decision: `operations.backend = "jail"`.** It fits into the
abstraction that ADR-0009 already defined (`local` | `ssh` | `container`), for the case where
`hx` runs on the host and wants to jail only the agent's commands. Small, well
bounded, and ADR-0009 already anticipated the shape.

**Configuration the stack requires** (the network is `off` by default in `ai-jail`):
loopback allowed for CLIProxy (`127.0.0.1:8317`) and for the shim; `~/.claude`
mounted only if `runtime: claude_agent` is used; the project directory
writable; `$HOME` private (the default already is).

This also partially addresses the ROADMAP's long-term gap
(*"stronger isolation than a container"*) for the local case — it is not a microVM, but it is
much more than nothing on the host.

### D9. `hx` publishes memory as an `EventSubscriber` — it does not build a store

The `EventLog` **already** has a list of subscribers: that is how the `LangfuseExporter`
works (ADR-0011), without touching the `AgentLoop` or the `Orchestrator`.

**Decision:** `MemoryExporter implements EventSubscriber`, the exact same shape as the
Langfuse exporter. It POSTs observations to the `ai-memory` HTTP endpoint. Off by
default (`[memory] enabled = false`), zero new dependencies (`fetch`, which the
`LLMClient` already uses).

| Alternative | Why not |
|---|---|
| `hx` implementing its own memory store | Redoing wiki + FTS5 + entities + typed handoff is an entire project. `ai-memory` already exists, is MIT, and the ROADMAP always treated memory as "served", not "built". |
| `hx` calling the `ai-memory` MCP as a client | `hx` would become an MCP client besides an MCP server. `ai-memory` also exposes HTTP; a POST is simpler than a JSON-RPC handshake. |
| Doing it via the user's `.ai/hooks/*` hook | It works, and remains possible. But capture is platform infra, not project policy — it deserves to be first-class as Langfuse is. |

**Cost if wrong:** if `ai-memory` changes its HTTP contract, an exporter breaks —
isolated, can be turned off, and the `EventLog`'s `[observability] assinante falhou` already swallows
subscriber exceptions without bringing down the run (Phase 2 precedent).

### D10. Typed handoff is **additive**, it does not replace the return string

Today a sub-agent returns `AgentResult.output` — a string — which becomes the result
of the parent's tool call. That **does not change**: it is what the parent model reads.

**Decision:** `ai-memory`'s typed handoff comes in **alongside**, as tools in
`hx`'s `ToolRegistry` — `memory_search`, `memory_handoff_create`,
`memory_handoff_claim`. The agent **decides** when to use them, just like `note_append`
(ADR-0007 already established this philosophy: externalizing decisions is an agent habit,
not harness magic).

The three places where handoff pays off:

1. **CC → `hx` boundary.** Claude Code creates a handoff with what it has already learned
   (architecture, approaches that failed, decisions) and delegates `hx__implement`. The
   workflow **claims** the handoff in the first phase and starts with context, not with
   a sentence.
2. **`hx` → CC boundary.** The workflow finishes, creates a return handoff with what
   it discovered; Claude Code claims it and keeps the knowledge.
3. **Between runs.** A workflow that ran yesterday left entities and decisions; today's
   one searches before starting.

Handoffs are *"typed, owned, claimed once"* in `ai-memory` — the "claimed
once" semantics is what prevents two agents from acting on the same state.

### D11. Privacy boundary — `hx`'s `EventLog` carries secrets

**This is the highest-risk point of phase 6d.** `.ai/runs/*/events.jsonl` contains
`tool_call.args` and `tool_call.result` truncated at 300 chars. If a tool read a
credentials file, **it is there**. `ai-memory` has a multi-user mode and a shared
store — forwarding this is a real leak.

**Decision: conservative allowlist, explicit opt-in for tool I/O.**

- The `MemoryExporter` publishes by **`kind` allowlist**, not everything:
  `workflow_start`, `phase_done`, `run_end`/`agentic_run_end`, `validation`,
  `review`, `escalate_model`, `budget_stop`.
- From `tool_call`, by default only the **shape** goes: tool name and ok/failure. **Never**
  verbatim `args`/`result`, unless `[memory] capture_tool_io = true` is explicit.
- `[memory] exclude_kinds` allows tightening further; `ai-memory`'s own `[capture]`
  (exclusion by path) is the second barrier.

A conservative default because the failure mode is asymmetric: losing an observation
costs context; leaking a credential costs the account.

### D12. `note_append` and memory do not compete — they are L1 and the database

| | `note_append` → `NOTES.md` | `ai-memory` |
|---|---|---|
| Scope | ONE run | across runs, agents, machines |
| Cost | zero (local file) | network + server |
| Survives compaction (Phase 5) | yes, lives outside the window | yes, lives outside the process |
| Available offline | yes | no |

**Decision:** keep both, with no overlap of role. `note_append` remains
the cheap mitigation that ADR-0007 recommends for decisions within the run; memory is
for what needs to survive the run. A workflow phase may, at the end, promote
`NOTES.md` to a memory entity — but that is the workflow's choice, not
automatic.

---

## 4. Contracts

### 4.1 `src/workflows/types.ts` (Phase 6a)

```ts
export interface PhaseResult {
  ok: boolean;
  reason?: string;                       // "budget_exceeded" | "gates_failed" | …
  output?: string;                       // texto que a fase produziu (se houve LLM)
  artifacts?: Record<string, string>;    // nome → valor curto OU caminho em runDir
}

export interface Ctx {
  readonly cfg: Config;
  readonly input: Record<string, unknown>;   // validado contra Workflow.input
  readonly log: EventLog;
  readonly spend: Spend;
  readonly budget: Budget;
  readonly hooks: HookRegistry;
  readonly registry: ToolRegistry;
  readonly runDir: string;
  /** Roda um perfil de agente. Despacha por `runtime` como `runnerFor` já faz. */
  agent(profileName: string, task: string, opts?: {
    extraContext?: string; fraction?: number; budget?: Budget;
  }): Promise<AgentResult>;
  /** Roda os portões determinísticos de `[validation]`. */
  gates(): Promise<ValidationReport>;
  /** Shell dentro do backend `operations` configurado. */
  sh(cmd: string): Promise<{ exitCode: number; stdout: string; stderr: string }>;
  /** Estado mutável entre fases: contadores, relatórios, artefatos. */
  readonly state: RunState;
}

export interface Phase {
  /** Pode chamar LLM (via ctx.agent) ou ser puro (ctx.gates/ctx.sh). */
  run(ctx: Ctx): Promise<PhaseResult>;
  /** DETERMINÍSTICO — zero token. First-match-wins. */
  next(result: PhaseResult, st: RunState): string | "DONE" | "FAIL";
}

export interface Workflow {
  name: string;                              // vira o sufixo da tool MCP
  describe: string;                          // vira a description da tool MCP
  input: Record<string, unknown>;            // JSON Schema do input
  profiles?: string[];                       // perfis exigidos — validados no load
  initial: string;
  phases: Record<string, Phase>;
}
```

### 4.2 `runWorkflow` — the generic runner (Phase 6a)

```
runWorkflow(wf, input) -> WorkflowSummary:
  valida input contra wf.input; valida wf.profiles contra os perfis carregados
  st = { phase: wf.initial, history: [], corrections: 0, escalations: 0 }
  log.emit("workflow_start", { name, input })
  for (;;):
    try:
      spend.check(budget)                      # teto de gasto a cada passo
      phase  = wf.phases[st.phase]             # fase inexistente → erro claro
      result = await phase.run(ctx)
      st.history.push({ phase: st.phase, ok: result.ok, reason: result.reason })
      merge result.artifacts em st.artifacts
      next = phase.next(result, st)            # determinístico
      log.emit("phase_done", { phase: st.phase, next, ok: result.ok })
    catch BudgetExceeded: return finish("halted_budget")
    catch LLMError:       return finish("halted_llm_error")
    finally: checkpoint(st)                    # state.json
    if next == "DONE": return finish("completed")
    if next == "FAIL": return finish(result.reason ?? "failed")
    st.phase = next
```

Budget, hooks, `EventLog`, checkpoint and the handling of `LLMError`/`BudgetExceeded`
live **here, once**. Every workflow inherits them for free — that is what makes writing a
new one cheap.

`WorkflowSummary = { runId; workflow; outcome; phases: string[]; spend; runDir; artifacts }`.

### 4.3 `src/mcp/server.ts` (Phase 6b)

JSON-RPC 2.0 over stdio, without an SDK (D1):

| Method | Behavior |
|---|---|
| `initialize` | returns a fixed `protocolVersion`, `capabilities: { tools: {} }`, `serverInfo` |
| `tools/list` | enumerates the registry → one tool per workflow (D2), name `hx__<name>` |
| `tools/call` | validates the session ceilings (D3) → new `Orchestrator.create` (D6) → `runWorkflow` → result |
| `notifications/progress` | emitted by `phase_done` **when the client sent a `progressToken`** |

Result of `tools/call`: `{ outcome, phases, spend, runDir, artifacts }` — large
objects go to disk, the path comes back. A session-ceiling error comes back as a
tool error (the model can read it and react), not as a crash.

### 4.4 `src/memory/` (Phase 6d)

```ts
// src/memory/exporter.ts — mesma forma de src/observability/langfuse.ts
export class MemoryExporter {
  static async fromConfig(cfg: Config): Promise<MemoryExporter>;
  readonly subscriber: EventSubscriber;   // plugado em EventLog.subscribers
}

// src/memory/client.ts — HTTP puro, sem SDK (fetch, como o LLMClient)
export interface MemoryClient {
  observe(o: { project: string; session: string; kind: string;
               fields: Record<string, unknown> }): Promise<void>;
  search(q: { project: string; query: string; limit?: number }): Promise<MemoryHit[]>;
  handoffCreate(h: { project: string; title: string; body: string;
                     tags?: string[] }): Promise<{ id: string }>;
  handoffClaim(c: { project: string; id?: string }): Promise<Handoff | null>;
}
export interface MemoryHit { title: string; excerpt: string; path: string; score: number }
export interface Handoff { id: string; title: string; body: string; createdBy: string }
```

**Tools in the `ToolRegistry`** (registered by `memoryTools(cfg, log)` in
`rebuildRegistry`, only when `[memory].enabled`):

| Tool | `mutates` | Semantics |
|---|---|---|
| `memory_search(query, limit?)` | no | search in the current project; returns titles + excerpts + paths |
| `memory_handoff_create(title, body, tags?)` | no¹ | publishes state for another agent to claim |
| `memory_handoff_claim(id?)` | no¹ | claims (once) the most recent handoff or the one with `id` |

¹ `mutates` in `hx` means *"wrote to the repository"* — which is what fires the gates
(Phase 5, `loop.mutated`). Writing memory is **not** a repository mutation, so
`mutates: false`: a handoff must not fire `bun test`.

**Config:**

```toml
[memory]
enabled          = false                        # opt-in
url              = "http://127.0.0.1:7077"
project          = ""                           # "" = basename(projectRoot)
token_env        = "AI_MEMORY_TOKEN"            # bearer, lido do ambiente
capture_tool_io  = false                        # D11 — default conservador
exclude_kinds    = []
```

**Scope contract:** `project` default = `basename(cfg.projectRoot)`, the same
name Claude Code will use when registering the `ai-memory` MCP in the same repository.
It is this name agreement that makes both sides see the same memory — and it is the only
thing that needs to match between the two configurations.

---

## 5. What stays in `hx` — the test, and the catalog

### The test

A flow belongs in `hx` as a state machine when **all four** hold:

1. The **sequence of phases is fixed** — only the *content* of each phase needs an LLM.
2. The **transitions are verifiable without judgment** — a test, a lint, an exit
   code, a file that exists.
3. It is worth running **unsupervised**, with a hard ceiling and an auditable log.
4. You want a **verdict + artifact**, not a conversation.

Did any fail? It stays in Claude Code. Open investigation, "understand this and tell me what
you would change", anything where the next step depends on judgment about what
was just learned — that is **not** a state machine. Forcing it turns into bureaucracy.

### Catalog

**In v1** (they prove the engine works, covering three different shapes):

| Workflow | Graph | Gates | Why this one |
|---|---|---|---|
| `implement` | IMPLEMENT → VALIDATE → CORRECT↺ → REVIEW → CORRECT↺ → DONE | types/lint/tests + reviewer | It is today's `run()`, ported. Proves the engine lost nothing (F1). |
| `fix-failing-tests` | RUN_SUITE → LOCALIZE → PATCH → SUITE_SCOPED↺ → FULL_SUITE → DONE | the suite itself | Loop driven by data (the list of failures), not by a counter. |
| `agentic` | a single phase: the `manager` loop | `commit` tool | Exposes `runAgentic()` as a workflow — gives Claude Code the option to delegate open-ended work. Proves the engine accommodates the degenerate case. |

**Cataloged, not built** — each one is a file in `<projeto>/.ai/workflows/` when
it is needed:

| Workflow | Graph | Gate that closes each phase |
|---|---|---|
| `upgrade-dependency` | BUMP → INSTALL → BUILD → SUITE → (red) READ_CHANGELOG + PATCH_CALLSITES → SUITE↺ → REVIEW | build + suite |
| `apply-codemod` | FIND_SITES → (batch) TRANSFORM → TYPECHECK↺ → FULL_SUITE → REVIEW_DIFF | typecheck + suite |
| `triage-issue` | FETCH → REPRODUCE → *fails as expected* → LOCALIZE → FIX → *red→green* → REVIEW → PR | repro-first |
| `review-branch` | BUILD → SUITE → LINT → DIFF_REVIEW → SUMMARIZE | build/suite/lint |
| `release-prep` | BUMP → CHANGELOG → SUITE → BUILD_ARTIFACT → TAG | suite + build |
| `bisect-regression` | git-bisect running the repro at each step → EXPLAIN_CULPRIT | the repro command |
| `doc-sync` | DETECT_DRIFT → PATCH_DOCS → *docs build / link-check* → REVIEW | docs build |
| `data-migration` | WRITE → DRY_RUN → *dry-run 0 + invariant* → APPLY → VERIFY | dry-run + invariant |

---

## 6. Phases and acceptance criteria

### Phase 6a — workflow registry + generic runner

| # | Criterion | How to verify |
|---|---|---|
| F1 | `implement` as a workflow is **equivalent** to today's `run()` — same outcomes, same events, same accounting | the `e2e-fake-llm.test.ts` tests pass **with no assertion change** |
| F2 | `Orchestrator.run(task)` keeps existing and delegates to `runWorkflow(workflows.implement, { task })` | `hx run "x"` unchanged; `test/cli.test.ts` intact |
| F3 | A new workflow in `src/workflows/` shows up without touching the runner | test with a toy workflow (2 phases) |
| F4 | The project's `.ai/workflows/*.ts` are loaded dynamically; `[workflows] enabled=false` turns it off | test with a tmp fixture |
| F5 | Nonexistent phase / invalid input / missing profile → clear error, not a crash | error tests |
| F6 | `BudgetExceeded` → `halted_budget`; `LLMError` → `halted_llm_error`; both with `report.json` written | test with a `FakeLLM` that throws |
| F7 | `next()` never calls an LLM | inspection + `spend.llmCalls` unchanged per transition |

### Phase 6b — MCP server

| # | Criterion | How to verify |
|---|---|---|
| F8 | `initialize` / `tools/list` / `tools/call` respond with valid JSON-RPC 2.0 | conformance test with recorded bytes |
| F9 | `tools/list` has one tool per registered workflow, with the workflow's own `describe`/`input` | registry with 2 workflows → 2 tools |
| F10 | `tools/call` runs the workflow and returns `{ outcome, phases, spend, runDir, artifacts }` | test with `FakeLLM` |
| F11 | Session ceiling (`[mcp]`) crossed → tool returns an **error without running** | test that blows `max_workflow_calls` |
| F12 | Each `tools/call` creates a new `Orchestrator` — distinct `runId`/`runDir`/`Spend` | two calls → two run dirs |
| F13 | `progressToken` present → `notifications/progress` per phase; absent → no notification | two tests |
| F14 | T1 kept — no new dependency | `package.json` without `dependencies` |

### Phase 6c — sandbox and wiring

| # | Criterion | How to verify |
|---|---|---|
| F15 | `operations.backend = "jail"` runs commands via `ai-jail`; argv verifiable without the binary | injectable seam (Phase 3's `sshSync`/`execSync` pattern) |
| F16 | `doctor` reports the stack: registered workflows, `[mcp]` ceilings and operations backend | `test/cli.test.ts` |

### Phase 6d — memory and handoff (`ai-memory`)

| # | Criterion | How to verify |
|---|---|---|
| F20 | `[memory].enabled = false` (default) → no requests, no tools registered, behavior identical to today's | existing suite unchanged + test of the disabled path |
| F21 | `MemoryExporter.subscriber` publishes only the allowlisted `kind`s (D11) | test with `FakeClient`: emits 10 kinds, checks the published ones |
| F22 | `capture_tool_io = false` (default) → `tool_call` publishes **only** name + ok/failure; never `args`/`result` | test that emits `tool_call` with a secret in `args` and asserts it does not leak |
| F23 | `capture_tool_io = true` → publishes the I/O; `exclude_kinds` removes kinds even from the allowlist | two tests |
| F24 | A subscriber that throws does **not** bring down the run (Phase 2 precedent) | `FakeClient` that rejects → run completes |
| F25 | `memory_search` / `memory_handoff_create` / `memory_handoff_claim` registered with `mutates: false`; a handoff does **not** fire the gates | registry test + `loop.mutated` test |
| F26 | `project` default = `basename(projectRoot)`; `token_env` read from the environment, never from the TOML | `test/config.test.ts` |
| F27 | A workflow can claim a handoff in the 1st phase and create a return one in the last | workflow test with `FakeClient` |

### Cross-cutting (all four phases)

| # | Criterion |
|---|---|
| T1 | Zero runtime dependencies in the core — `package.json` without `dependencies`; MCP by hand (D1) |
| T2 | `strict`, no `any`; `bun run check` green |
| T3 | No assertion of the ~207 existing tests changes |

---

## 7. Security and limits

### 7.1 The shim re-proxies the subscription — ToS risk

Pointing `ANTHROPIC_BASE_URL` at a shim that fronts a Claude **subscription**
(Pro/Max) and re-serves it as an API is a gray area of the ToS: the plan is for interactive
use through the official apps, not for arbitrary re-proxying. It may trigger account
protection.

**Structural mitigation the stack already has:** the **delegation** path does not go
through the shim. `hx` talks directly to CLIProxy in OpenAI format, as `hx run` already
does today. Only the main Claude Code session goes through the shim. Whoever wants to avoid
the risk entirely uses Claude Code with a normal login and keeps only the MCP delegation
— the stack works without the shim, with less model reach.

### 7.2 What delegation inherits

The MCP server gives Claude Code the ability to run workflows that write
files and run commands. The guards are **not** new — they are `hx`'s:
`[tools].allow_commands`, the hooks (`BEFORE_TOOL_CALL` can veto by name),
`[validation].gates`, and the `Sandbox`/`operations`. What this spec adds is the
**session** ceiling (D3), which is the only guard that was missing for autonomous use.

### 7.3 Failure modes of the stack

| Component goes down | Effect |
|---|---|
| shim | Claude Code talks to no model at all. MCP delegation keeps working. |
| CLIProxy | shim and `hx` fail; workflows end `halted_llm_error` with `report.json` |
| MCP server | the tools disappear from Claude Code; it carries on alone |
| `ai-jail` | nothing runs — it is the external wrapper. A visible failure at launch, not a silent one. |
| `ai-memory` | the subscriber fails and is swallowed (F24); memory tools return an error like any tool. Runs continue. Context between agents is lost, not the work. |

### 7.4 What memory can leak (D11)

The risk surface of phase 6d is **not** `ai-memory` — it is what `hx` decides
to send to it. `events.jsonl` carries `tool_call.args`/`result`: if a tool read
`.env` or a credentials file, the truncated content is in the event.

Three barriers, in this order:

1. **`kind` allowlist** in the `MemoryExporter` — most events never leave.
2. **`capture_tool_io = false` by default** — from `tool_call` only name + ok/failure leaves.
   Turning it on is a conscious decision, per repository.
3. **`ai-memory`'s own `[capture]`** — exclusion by path, a second net.

And `token_env`: the `ai-memory` bearer is read from the **environment**, never from
`config.toml` — the same discipline `[llm].api_key_env` already follows (F26). In a
multi-user/shared `ai-memory`, `capture_tool_io = true` must be treated
as a team decision, not an individual one.

---

## 8. Risks

1. **Scope.** Three phases, each with its own plan and SDD. Trying it in a single step
   repeats the mistake ADR-0015 avoided. **Mitigation:** 6a is self-sufficient and useful
   on its own (it organizes `run()`); 6b only makes sense afterwards; 6c is independent and can
   come at any time.
2. **F1 is the hardest criterion.** Porting `run()` to the engine without changing any
   existing assertion is the same kind of constraint as D11 (Phase 4) and D-carry
   (Phase 5) — both passed, but required the discipline of "byte-equivalent when
   absent". **Mitigation:** 6a starts with the test, not with the engine.
3. **MCP protocol drift** (D1). **Mitigation:** pinned `protocolVersion` + conformance
   test.
4. **`ai-jail` is Linux/macOS.** The current development environment is Windows —
   `operations.backend = "jail"` and the process wrap cannot be exercised here.
   **Mitigation:** an injectable seam (F15) verifies the argv construction without the binary;
   the real spawn test is `skipIf(win32)`, like Phase 3's SSH/container ones.
5. **A project workflow (`.ai/workflows/*.ts`) runs with full privilege**, like
   the hooks. Same trust model as ADR-0008, same off switch.
6. **Leak through memory capture** (D11/§7.4). It is the most expensive risk of the stack
   because it fails silently and outside the process. **Mitigation:** three
   layered barriers, a conservative default, and F22 is a test that injects a secret
   into `args` and asserts that it does not get out.
7. **Coupling to two external binaries** (`ai-jail`, `ai-memory`), both from the
   same author and young. **Mitigation:** each one comes in behind an interface that
   `hx` already has (`operations.backend`, `EventSubscriber`) and each one is opt-in with
   defined degradation (§7.3). Neither is a build dependency. Swapping either one
   for another project means implementing an interface, not refactoring the harness.
8. **The project name must match** between `hx`'s `[memory].project` and the scope
   Claude Code uses in the `ai-memory` MCP. If they diverge, the two sides
   write memories that never meet — a silent and confusing failure.
   **Mitigation:** default derived from `basename(projectRoot)` on both sides (F26) and
   `doctor` prints the effective `project` (F16).

---

## 9. First step

Phase 6a, and only it:

```bash
git switch -c ts-fase-6a
```

Write the phase 6a plan (workflow registry) from
§4.1/§4.2 and criteria F1–F7. The order within the phase is: **first** prove F1
(the `e2e-fake-llm.test.ts` tests keep passing against a ported
`implement`), **then** generalize.

### Order of the phases, and why

| Phase | Depends on | Delivers value on its own? |
|---|---|---|
| **6a** workflow registry | — | **yes** — organizes `run()` and unblocks flow authoring, even without Claude Code |
| **6b** MCP server | 6a (there is nothing to expose without workflows) | yes — delegation comes into existence |
| **6c** quota + sandbox | — (independent) | yes — can come at any time |
| **6d** memory + handoff | none technically; **pays off more after 6b** (the CC↔`hx` handoff is the half that matters) | partially — on its own it gives memory across `hx` runs; the big gain is with 6b |

6a is the real bottleneck. 6c is the only one that can be done in parallel without file
conflicts. 6d before 6b delivers only half the value — it is worth waiting, unless
memory across `hx`'s own runs is already being missed.
