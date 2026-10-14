# RESEARCH-0003 — The Decode course's reference architecture vs. today's `hx`

- **Status:** done
- **Date:** 2026-09-02
- **Question:** what does the reference architecture of the course *Building a Coding Agent From
  Scratch* (Decoding AI Magazine / Paul Iusztin, lessons 1–4) have that `hx` does not, what
  of it is worth adopting, and does the current coupling of `hx`'s modules block any item?
- **Method:** reading the code in `harness/` (branch `spec-0003-tui`, 152 test
  functions in `tests/`), ADRs 0002/0006/0007/0008/0009/0012, `SPEC-0001` §2/§7,
  `SPEC-0003`, [Gaps and triggers](../concepts/lacunas-e-gatilhos.md) and `AGENTS.md` (until 2026-10-06 in .ai/). The Decode points come
  from the summary provided in the briefing (they were not re-verified at the source — see *Sources*).
  Every claim about `hx` cites `arquivo:linha` or `arquivo::símbolo`.

---

## 0. The answer in five lines

`hx` already is, structurally, what Decode describes: a headless harness at the center,
interfaces plugged in from outside, tools with no knowledge of the interface, sandbox via Option 2.
The real gaps are in **context engineering** (microcompaction, skills tier 3,
memory across sessions) and in the **feedback loop** (LSP/diagnostics). Two of them cost
tens of lines and no dependency; the expensive ones already have a named trigger in the ROADMAP and the
trigger **has not fired**. There are also two coupling defects worth fixing because they
are *bugs*, not aesthetics.

---

## A. Parity table

Legend: **✔** has · **◐** partial · **✘** does not have.

### A.1 — Lesson 1: overall architecture

| Decode point | `hx` | Evidence |
|---|---|---|
| Headless harness at the center, with no interface of its own | ✔ | `cli.py:99` opens the TUI; `cli.py:66-74` runs headless; both go through the same `Orchestrator` |
| Interfaces plug in from outside, they do not invade the core | ✔ | `tui/app.py:106` imports only `orchestrator.machine`; grep `orchestrator` in `kernel/` and `tools/` → 1 occurrence, and it is a comment (`tools/agentic.py:2`) |
| LLM Providers | ✔ | `kernel/llm.py` — single port; multi-provider through CLIProxy (ADR-0010), not through a library |
| Sandbox | ✔ | `operations/__init__.py:49-62` (6-op Protocol) + `local`/`ssh`/`container`; ADR-0009 |
| Permissions | ◐ | prefix allowlist (`tools/shell.py::_allowed`) + hook gate (`hooks/registry.py:67`). No modes, no interactive "ask". `Tool.dangerous` (`tools/__init__.py:16`) is a **dead field**: grep shows only the definition and `tools/shell.py::make_tools` setting it — nobody reads it |
| Memory | ◐ | a single `AGENTS.md` (until 2026-10-06 in .ai/) (`config.py:47`, injected in `machine.py:151-153`). No recursive discovery, no `MEMORY.md`. `note_append` (`tools/notes.py`) is a **per-run** scratchpad, it dies with the run |
| Skills | ◐ | tiers 1 and 2 complete (`skills/loader.py:54-58` catalog, `:64-71` `skill_open`); tier 3 partial — see A.4 |
| LSP Server | ✘ | grep `lsp\|diagnost` in `harness/` → 0 occurrences |
| Evals / observability on top | ◐ | Langfuse as an `EventLog` subscriber (ADR-0011); evals do not exist, and it is a declared long-term gap (`ROADMAP:27`) |
| Injected `AgentDeps` (cwd, emit, gate, resolvers) | ◐ | functional equivalent spread out: each `make_tools(...)` receives what it needs in `machine.py:115-147`. There is no single object — see §B.2 |

### A.2 — Lesson 2: loop, TUI and queues

| Point | `hx` | Evidence |
|---|---|---|
| ReAct loop | ✔ | `kernel/loop.py:63-151` |
| Explicit boundaries (`MODEL_REQUEST`, `WOULD_STOP`) | ◐ | the points exist (`loop.py:64` top of the iteration; `loop.py:126` "no tool_calls = finished") but they are neither named nor exposed |
| Steering (Enter, injected before the next call) | ✔ | `loop.py:86-93` drains the queue before `BEFORE_LLM_CALL`; `tui/app.py:57` enqueues |
| Follow-up (Alt+Enter, only at the end of the turn) | ✘ | there is **one** queue (`session.py:66`); `tui/app.py:57` sends everything to steering |
| Cooperative abort that clears both queues | ◐ | stops at the next boundary (`loop.py:64-68`, `tui/app.py:74-82`), but **does not clear the steering queue**: `session.py:71` only does `cancel.clear()`; text enqueued before a Ctrl+C reappears in the following `send()` |
| Append-only JSONL session log, 1 line per turn, `--resume` | ◐ | there is an `events.jsonl` per *run* (`kernel/events.py:23`), but it is a trace per *event*, not per turn, and it does not contain `messages`. `state.json` is **write-only** (`machine.py:46-49`; grep confirms no reader). No `--resume` in `cli.py` |
| No database | ✔ | everything in `.ai/runs/<id>/`; Postgres explicitly out of scope (`SPEC-0001:33`) |
| Events as typed frozen dataclasses | ✘ | `EventLog.emit(kind: str, **fields)` (`events.py:27`); consumers dispatch by string (`tui/render.py::event_to_text`) |
| The tool describes, the interface decides how to draw | ✔ | `render.py` is a pure function over the dict; the tool returns `str` and nothing else |
| No `max_steps` | ✘ (deliberate divergence) | `profiles.py::AgentProfile.max_iterations` (default 25), consumed in `loop.py:63` |

### A.3 — Lesson 3: sandbox

| Point | `hx` | Evidence |
|---|---|---|
| Option 2 (only tool execution crosses over) | ✔ | ADR-0009 cites the same article and adopts Option 2 explicitly |
| `CommandExecutor` interface with implementations | ✔ | `Operations` Protocol (`operations/__init__.py:49-62`); `Sandbox` accepts a Path or Operations (`tools/fs.py:16-23`) |
| Docker / Modal backends | ◐ | `container` via `docker exec`; Modal refused for being a paid service (`ROADMAP:36`) |
| Isolation ladder (fork → container → gVisor → microVM) | ✔ documented, ✘ implemented above container | ADR-0009 §"What the container backend is NOT" |
| Every tool crosses the executor | ✘ | **real leak**: `tools/agentic.py::commit` calls `subprocess.run(["git", ...])` directly and `validation/gates.py` runs via local `run_shell` (`operations/__init__.py:33`). With `backend=ssh|container` the agent edits remotely and validates/commits locally |

### A.4 — Lesson 4: context engineering

| Point | `hx` | Evidence |
|---|---|---|
| Hand-written `AGENTS.md` with a line cap | ✔ (stricter) | .ai/AGENTS.md:3 (today `AGENTS.md`) declares a cap of ~100 lines; Decode uses 300/600 |
| Recursive discovery by directory, root-most first, provenance header | ✘ | `config.py:47` is a single path; `machine.py:151-153` reads one file |
| `MEMORY.md` auto-extracted at the end of the session (1 cheap LLM call, dated bullet, append-only, cap 200 lines/25 KB) | ✘ | nothing equivalent. Trigger already named in `SPEC-0001:180` ("same error fixed in 3 different tasks") — **has not fired** |
| Memory compression (rewrite merging superseded notes) | ✘ | depends on the item above existing |
| Skills tier 1 (catalog) | ✔ | `skills/loader.py:54-58`; ADR-0002 |
| Skills tier 2 (`SKILL.md` on demand) | ✔ | `skills/loader.py:64-71` |
| Skills tier 3 (manifest with **exact paths relative to the cwd**) | ◐ | `skills/loader.py:68-70` lists the supporting files **relative to the skill's directory**; `read_file` resolves relative to the project root (`tools/fs.py:25-33`). The agent receives `['scripts/x.py']` and has to guess the `.ai/skills/<nome>/` prefix |
| User-invocable-only skills (outside the catalog) | ✘ | every skill goes into the catalog |
| LSP tool with 4 ops (definition/references/hover/diagnostics), read-only, auto-allowed | ✘ | trigger recorded in `ROADMAP:30` — **has not fired** |
| Passive Diagnostics Enricher after write/edit | ✘ | but the seam exists: `AFTER_TOOL_CALL` already receives `tool=` in the context (`loop.py:180-181`) |
| `/clear` | ✘ | `tui/app.py` has no slash commands |
| Full compaction at 80% with a 6-part template | ◐ | compaction exists (ADR-0007, `kernel/compaction.py`), triggered by `input_tokens` (`compaction.py:29-30`), cut at a turn boundary (`:33-38`), head and tail preserved (`:78`, `:85-86`). What is missing is the **6-part template**: `_SUMMARIZER_SYSTEM` (`:59-68`) asks for dense prose with no fixed structure |
| The summary becomes a re-summarizable synthetic message | ✔ (emergent) | `compact()` returns `[head, summary_msg, *tail]` (`:104`) and the next pass treats `messages[2:]` as the "middle" (`:79`) — the merge comes for free, as in Decode |
| Microcompaction at 60% **without an LLM** (elides `ToolReturnPart` outside the tail) | ✘ | nothing equivalent; `compaction.py` only has the expensive path |

---

## B. Coupling analysis of `hx`

### B.1 — Are the declared boundaries respected?

Yes, verified. .ai/AGENTS.md:20-22 (today `AGENTS.md`) declares "`kernel/` does not import from `orchestrator/`;
`tools/` does not import from `orchestrator/`". Grep for `orchestrator` in `harness/kernel/` and
`harness/tools/` returns **one** occurrence, a comment (`tools/agentic.py:2`). The TUI
respects ADR-0012's rule ("never imports from `kernel/`"): `tui/app.py` imports
`prompt_toolkit`, `rich`, `.render` and `..orchestrator.machine` — nothing from `kernel`.

`machine.py:115-147` (`_build_registry`) is a classic *composition root*: it assembles
`Operations` → `Sandbox` → each family of tools receiving what it needs by parameter.

### B.2 — Does `tools/*` know about the interface?

No. No module in `tools/` imports `tui/` or instantiates an `EventLog`; whoever needs a
log receives it by parameter (`tools/subagent.py::make_tools(*, llm, log, spend, budget, …)`,
`tools/agentic.py::make_tools(cfg, log)`). That **is** Decode's `AgentDeps`, with one
difference: instead of a single object, the dependencies travel as named parameters of
each factory. The price: the signature of `subagent.make_tools` has 9 parameters and
`team.make_tools` 7 — if a seventh dependency shows up, grouping them into an `AgentDeps` stops
being cosmetic. Today it still is: **do not refactor**.

### B.3 — Is the `EventLog` a good EventSink?

It is undersized, and for now that is right. Two concrete problems:

1. **Presentation inside the kernel.** `events.py:31-32` does a `print()` of the event. That is
   an interface concern in the innermost module. It was worked around by a parameter
   (`echo=False` in `machine.py:53`, used by `tui/app.py:108` and `cli.py:103`), not
   removed. Turning the echo into a `ConsoleSink` subscriber costs ~5 lines and would leave the
   kernel without presentation I/O — but no real problem follows from it today.
2. **Loose dicts with `kind: str`.** Real cost: `tui/render.py` dispatches by string and has
   a `_HIDDEN` set of names; a new event with a renamed field only fails at runtime, and
   `LangfuseExporter` reads the same fields on its own. With **two** dict-tolerant
   consumers, typing everything is a theoretical gain. The honest trigger: when a third
   consumer needs the same fields with a guarantee (session persistence is the
   natural candidate), then frozen dataclasses pay off.

There is also a loose seam: `machine.py:276` does `self.log.subscribers.append(...)`
mutating a public list instead of calling an API (`EventLog` has no `subscribe()`).

### B.4 — Where the seams are good and where they leak

| Seam | Verdict | Evidence |
|---|---|---|
| `LLMClient` | good | single port (`kernel/llm.py`), additive streaming by keyword (`llm.py:53-55`), cost estimated in one place (`:134-142`) |
| `Operations` | good in design, **leaky in use** | minimal Protocol (`operations/__init__.py:49-62`), but `validation/gates.py` and `tools/agentic.py::commit` do not go through it — see A.3 |
| `HookRegistry` | good | two primitives (`hooks/registry.py:54-77`), the gate blocks before `tools.call` (`loop.py:164-170`) |
| `Tool.dangerous` | dead | declared in `tools/__init__.py:16`, written in `shell.py`, read by nobody |
| `AgentSession` | loose | `_profile`/`_tools` are filled in **after** the constructor by the caller (`session.py:68-70`, `machine.py:289`): the object exists in an invalid state between construction and the first `send()` |
| `Channel` | one-directional by construction | only `put_event`/`put_chunk`/`put_result`/`get`/`drain` (`session.py:23-49`). There is no way back TUI→tool |
| `messages` shared by reference | fragile, and the code knows it | `loop.py:97-101` explains that it needs to re-point `self.messages`; `session.py:88` re-syncs after each `run()` |

### B.5 — Does any coupling block the items in section A?

| Intended item | Blocks? | Why |
|---|---|---|
| Microcompaction without an LLM | **no** | `turn_boundaries()` (`compaction.py:33-38`) already gives the cut point and the tool message is a flat dict (`loop.py:144-145`) — swapping `content` for a placeholder is an in-place edit. ~25 lines + a structural test, in the same file that already has the tool_call/tool_result pair validator |
| Diagnostics Enricher | **no** | `AFTER_TOOL_CALL` already receives `tool=` and `agent=` (`loop.py:180-181`) and the filter can return the transformed result (`registry.py:54-59`). It fits entirely in a `.ai/hooks/*.py` file, **zero kernel lines** |
| LSP tool | not structurally | it is a new dependency/infra (`ty` process + JSON-RPC), not coupling. It goes in as one more `Tool` in the registry |
| Skills tier 3 with a resolved path | **no** | `skills/loader.py:68-70` already has the paths; what is missing is re-expressing them relative to the project root |
| `MEMORY.md` at the end of the session | almost not | an "end of session" event is missing: `AGENT_SETTLED` (`registry.py:26`) fires per *loop turn*, not at the *end of the conversation*. A new event in `AgentSession` solves it |
| `--resume` / durability | partially | `RunState.checkpoint` serializes `self.__dict__` (`machine.py:46-49`), which does **not** include `messages`; and the history lives shared between `AgentLoop` and `AgentSession` (B.4). It requires deciding who owns the history |
| Permissions with interactive "ask" | **yes** | it is the only item that requires a structural change: `Channel` is one-directional (`session.py:23-49`); asking the human from inside a tool needs a return channel and blocking on the worker thread |

### B.6 — Target module organization (conservative)

The current tree (`kernel` / `orchestrator` / `tools` / `operations` / `skills` / `hooks` /
`tui` / `observability` / `validation`) **already is** the "headless harness + pluggable
interfaces" pattern. I do not recommend renaming or moving any package. I recommend three adjustments, in
order of justification:

1. **Close the `Operations` leak** (a fix, not aesthetics): `run_gates` and
   `tools/agentic.py::commit` must execute through the sandbox's `ops`. Today
   `[operations].backend = "ssh"` produces an incoherent and silent state — it edits there,
   validates here. ADR-0009 already decided the correct architecture; this is execution debt.
2. **Fix or remove `Tool.dangerous`.** A dead field in a central type is a promise
   of behavior that does not exist. Removing it costs 2 lines; keeping it requires B.5/permissions.
3. **Do not do now, record the trigger:** `ConsoleSink` in place of `echo`,
   `EventLog.subscribe()`, grouped `AgentDeps`, typed events. All of them are real
   improvements and none solves an observed problem.

---

## C. Item-by-item deliberation

| # | Decode item | Verdict | Justification (philosophy + trigger) |
|---|---|---|---|
| C1 | **Microcompaction at 60%, without an LLM** | **ADOPT** | It is literally "maximum deterministic validation, LLM only when it adds value": it elides tool output without calling a model, and nothing is lost because the tool's *input* stays in the history. It reuses `turn_boundaries()`. Estimated cost: ~25 lines in `compaction.py`, 1 new config, 2 tests. **Best value/cost ratio of this whole research.** |
| C2 | **6-part template in the summary** | **ADAPT** | Edit `_SUMMARIZER_SYSTEM` (`compaction.py:59-68`) to ask for goal / constraints / progress / decisions / next steps / critical context. Cost ~0, and it improves the re-summarizability that `hx` already has for free. Do it together with C1. |
| C3 | **Re-summarizable synthetic summary** | **already has it** | `compaction.py:79,104` — nothing to do. |
| C4 | **Skills tier 3 with paths relative to the cwd** | **ADOPT** | ~5 lines in `skills/loader.py:68-70` + 1 test. Today the manifest exists but is unusable without the agent guessing the prefix — it is a usability bug in ADR-0002, not a new feature. |
| C5 | **Passive Diagnostics Enricher** | **ADAPT** | Adopt the *idea* without LSP: an `AFTER_TOOL_CALL` hook in `.ai/hooks/` that, after `write_file`/`edit_file` on a `.py`, runs `ruff check --output-format=concise` on the file and appends at most N errors; silent on a clean file. Zero dependencies (ruff is already a gate in `config.toml`), zero kernel. It captures most of "the cheapest feedback loop in the system". |
| C6 | **LSP tool (4 ops) + `ty` server** | **DEFER — trigger has not fired** | `ROADMAP:30` already lists "LSP as a tool" with the trigger *"changes the nature of code exploration — worth more research weight before designing"*. It requires a background process, JSON-RPC and a new dependency (forbidden without an ADR by .ai/AGENTS.md:13-15 (today `AGENTS.md`)). C5 delivers part of the value for ~1% of the cost. |
| C7 | **Auto-extracted `MEMORY.md`** | **DEFER — trigger has not fired** | `SPEC-0001:180` defines the trigger ("same error fixed in 3 different tasks"); `hx` has never run `--agentic` mode with a real model (`HANDOFF:141`), so there is not even a corpus for the trigger to fire. Record that Decode **already delivers the ready-made format** (dated bullet, append-only, cap 200 lines/25 KB, 1 cheap call) for when it fires — that is the value of this research here. |
| C8 | **Memory compression** | **REFUSE for now** | Depends on C7 existing. |
| C9 | **Recursive discovery of `AGENTS.md`** | **REFUSE for now** | `hx` points at a repository with one 26-line `AGENTS.md` (until 2026-10-06 in .ai/). Recursive discovery solves a monorepo with subprojects that have distinct conventions. Proposed trigger: *when `hx` is pointed at a repository with more than one subproject with different conventions*. |
| C10 | **User-invocable-only skills** | **REFUSE for now** | The catalog has 7 skills ≈ 100 tokens (`.ai/skills/`). An optimization without a problem. |
| C11 | **`/clear`** | **ADAPT** | Cheap (reset `session.messages` + re-emit the system prompt), but without C7 Decode's `/clear` loses half its meaning (it exists to *force writing the memory*). Do it only when C7 goes in, or as an isolated 10-line convenience if the TUI gains slash commands for another reason. |
| C12 | **Abort clears both queues** | **ADOPT (fix)** | `session.py:71` does not drain `steering`. It is an observable defect: text enqueued before a Ctrl+C reappears in the next `send()`. ~3 lines + 1 test. |
| C13 | **Follow-up (Alt+Enter) and a second queue** | **REFUSE for now** | The single queue covers the common case and ADR-0012 already chose "typing with the worker alive = steering". No reported use of "I want it to see this only when it finishes". |
| C14 | **Named boundaries (`MODEL_REQUEST`/`WOULD_STOP`)** | **REFUSE** | The points exist (`loop.py:64`, `:126`); naming them is a rename with no consumer. |
| C15 | **No `max_steps`** | **REFUSE (`hx` is right)** | Decode can do without it because it does not share a subscription quota with interactive Claude Code. `max_iterations` is a deterministic safety net — same family as `Budget`/circuit breaker (ADR-0006, `HANDOFF:177-180`). |
| C16 | **Events as frozen dataclasses** | **DEFER** | Two consumers tolerate dicts (§B.3). Trigger: when a third consumer requires the same fields with a guarantee — session persistence is the candidate. |
| C17 | **Per-turn JSONL session log + `--resume`** | **DEFER — trigger has not fired** | `ROADMAP:21` names the trigger ("when a long execution crashes for the first time"). **Caveat:** SPEC-0003 changes the cost of the trigger — losing an interactive session through Ctrl+D is much more frequent than an hours-long execution crashing. Worth watching and, if it bothers twice, considering the trigger fired. |
| C18 | **Sandbox Option 2 / `CommandExecutor`** | **already has it** | ADR-0009. But see C19. |
| C19 | **Every execution crosses the executor** | **ADOPT (fix)** | `commit` and `run_gates` bypass `Operations` (A.3). It is not adopting something from Decode — it is honoring ADR-0009 itself. |
| C20 | **gVisor / microVM** | **DEFER — trigger has not fired** | ADR-0009 §"Alternatives": only when `container` proves insufficient against real adversarial use. Besides, `ssh`/`container` **were never tested against real infra** (`HANDOFF:140`) — validating what exists comes before climbing the ladder. |
| C21 | **Modal** | **REFUSE** | `ROADMAP:36` and ADR-0009: a paid service, outside the "cheap, few dependencies" scope. Still right. |
| C22 | **allow/ask/deny permissions with modes** | **DEFER** | `--yolo` + allowlist + hook gate cover individual use. The trigger is already written in ADR-0009 §"When to turn on what": *the harness being used by someone who is not the repository's owner*, or unsupervised execution. Requires a bidirectional `Channel` (§B.5) — it is the most expensive item on the list. Meanwhile, resolve `Tool.dangerous` (§B.6.2). |
| C23 | **`AgentDeps` as a single object** | **REFUSE** | The composition root already exists (`machine.py:115-147`) and the boundaries are clean (§B.1). Refactoring 152 green tests for the sake of signature symmetry is exactly what the project's philosophy forbids. |
| C24 | **Evals layer** | **keep as long term** | `ROADMAP:27` already classifies it that way, rightly: it requires a corpus of tasks + infra for repeated execution. |

**Cheap and high value now:** C1, C2, C4, C5, C12, C19 — together, no new
dependency, no change to the shape of the messages, no change to the `Operations`/`Tool`/hooks
API. **Requires new infra/dependency:** C6 (`ty` + JSON-RPC), C20 (gVisor/microVM),
C21 (Modal, refused). **Deliberately rejected and still right:** C15 (`max_steps` —
ADR-0006/Budget), C21 (Modal — ADR-0009), C23 (DI refactoring — SPEC-0001 §2),
RAG-based compaction (ADR-0007 §Alternatives), asyncio (ADR-0012).

---

## D. Proposed spec queue

One new spec, a batch of fixes without a spec, and the rest of the `HANDOFF:143-152` queue
shifted by one. Renumbering specs not yet written costs nothing.

| Order | Spec | Scope in one sentence | Depends on | Trigger that justifies it |
|---|---|---|---|---|
| **1** | **SPEC-0004 — Context hygiene and cheap feedback** (new) | Microcompaction without an LLM (C1), 6-part template in the summary (C2), skills manifest with a resolved path (C4) and a diagnostics hook via `ruff` after write/edit (C5) | — | ADR-0007 already accepted the compaction trigger; SPEC-0003's TUI creates long sessions that multiply tool output in the history, which is exactly what microcompaction elides |
| **2** | *(no spec — batch of fixes)* | Abort clears the steering queue (C12); `commit`/`run_gates` through `Operations` (C19); `Tool.dangerous` removed or honored (§B.6.2) | — | They are defects against already accepted ADRs (0009, 0012), not features. They can go together with 0004 if the controller prefers a single cycle |
| 3 | SPEC-0005 — Global→project config cascade + MCP (was 0004) | Config cascade and MCP servers | — | `SPEC-0001:185`; `HANDOFF:150` declares the MCP trigger fired — **I did not verify** that claim in the repository |
| 4 | SPEC-0006 — Plugins (was 0005) | Bundle of skills+agents+hooks+mcp | 0005 | — |
| 5 | SPEC-0007 — Long-term memory (was 0006) | `<projeto>/.ai/memory/`, `MEMORY.md` in Decode's format (C7/C8/C11) | 0005 | `SPEC-0001:180` "same error 3×" — **has not fired** |
| — | LSP (C6) | `lsp` tool + `ty` server | 0004 (the cheap enricher comes first) | `ROADMAP:30` — **has not fired** |
| — | Resume/`--resume` (C17) | Readable `state.json` + serialized history | decide the owner of `messages` (§B.4) | `ROADMAP:21` — **has not fired**, but watch it (C17) |
| — | Permissions ask (C22) | Modes + bidirectional `Channel` | 0004 | ADR-0009 "used by a non-owner of the repo" — **has not fired** |

**The first one is SPEC-0004.** Three reasons: (i) it is the only one whose trigger has actually
fired — compaction was accepted in ADR-0007 and the TUI has just increased the volume of
history per session; (ii) it is entirely contained in `kernel/compaction.py`,
`skills/loader.py` and one file in `.ai/hooks/`, without touching `Operations`, `Tool` or the hooks
API, so it does not conflict with anything in the queue; (iii) it is the cheapest spec on the list and the
only one that improves *every* execution at once, because there is a single `AgentLoop`
(ADR-0001).

---

## Sources

- The repository's own code and docs, branch `spec-0003-tui` (all the `arquivo:linha`
  citations above were read in this session).
- Course *Building a Coding Agent From Scratch*, lessons 1–4 (Decoding AI Magazine, Paul
  Iusztin) — **content received as a summary in this research's briefing, not reread at the
  source**. Reference repository cited:
  `https://github.com/decodingai-magazine/building-a-coding-agent-from-scratch-course`
  (not accessed). Where parity depends on a fine detail of Decode (e.g. the
  exact behavior of the abort over the two queues), the comparison holds as an *inference
  from the summary*, not as a verified fact.
- ADR-0009 already cites lesson 3 of the same course; [Gaps and triggers](../concepts/lacunas-e-gatilhos.md) already cites
  lessons 4/5, 6, 7 and 8 — this research does not open a new source, it deepens one already accepted.
