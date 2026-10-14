# SPEC-0003 — Interactive mode: a Claude Code-style terminal TUI

- **Status:** implemented (the execution plan was removed on 2026-10-06; it is in the git history: `git log --all -- docs/superpowers`).
- **Date:** 2026-08-31
- **Scope:** a terminal REPL where the user talks to the `manager` agent and sees the team
  working in real time (events + token streaming), with steering (clean Ctrl+C and a live
  queue) and deterministic validation at turn boundaries. The current headless mode keeps
  existing, behind `--headless`.

---

## 1. Goal

Today `hx` is headless: a task goes in, `report.json` comes out. What is missing is the
Claude Code experience — a live session where you redirect the agent, see the tool calls
scrolling by, and the prose appearing while it generates. This closes the **Steering** gap
in the `ROADMAP` and triggers the **Own presentation layer** item.

The interactive mode **reuses** the `AgentLoop`, `runner_for`, `with_eager_skills`,
`EventLog.subscribers` (SPEC-0002) and the gate machinery. The kernel changes are additive
— three parameters in `AgentLoop`, a streaming mode in `LLMClient` — and every default
preserves the headless behavior byte for byte.

### Acceptance criteria (verifiable)

| # | Criterion | How to verify |
|---|---|---|
| C1 | `hx` with no args opens the TUI; `hx --headless "x"` runs today's path | `test_cli_surface.py` |
| C2 | `AgentSession.send()` keeps `messages` between calls | `test_session.py`: the 2nd `send` sees the history of the 1st |
| C3 | Ctrl+C stops the loop at the start of the next iteration, never in the middle of a tool call | `test_session.py`: `cancel` set after a tool call → returns `interrupted`, tool does not re-run |
| C4 | Queued steering is injected as a user turn at the boundary | `test_session.py`: `steering.put` during the loop → `[steering]` appears in `messages` |
| C5 | After settle, if the agent changed files in the turn (`loop.mutated`), the gates run; a failure re-runs the loop (bounded) | `test_session.py` with `FakeLLM` + fake gate |
| C6 | `LLMClient` with `on_chunk` streams deltas and still returns the same `LLMReply` | `test_llm_http.py`: fake SSE server |
| C7 | `on_chunk` with no `usage` in the stream → estimated tokens, run does not break | `test_llm_http.py`: stream with no usage chunk |
| C8 | `render.py` maps each event type to a renderable | `test_render.py`: `Console(file=StringIO)` |
| C9 | The TUI runs without a TTY in tests (pipe input + DummyOutput) | `test_tui_app.py` |
| C10 | The headless core stays installable and testable without `prompt_toolkit`/`rich` | `pytest` green with the `[interactive]` extra not installed |
| C11 | Headless does not regress | the current 112 tests pass without editing assertions |

### Out of scope (on purpose)

- **Global→project config cascade, MCP** → SPEC-0004 (the MCP trigger fired; it comes
  right after this one).
- **Plugins** (bundle of skills+agents+hooks+mcp) → SPEC-0005.
- **Long-term memory** (`<projeto>/.ai/memory/`, Akita `ai-memory` via MCP) → SPEC-0006;
  the trigger ("same error corrected 3×") has not fired yet.
- **Full-screen layout / mouse / panels** (Textual). The TUI is scrollback, like Claude
  Code.
- **Session resumption after a crash** — `state.json` remains write-only (a ROADMAP gap,
  its own trigger).
- **Talking directly to `researcher`/`reviewer`** — you talk to the `manager`, and watch the
  rest.
- **The 6 Windows test failures** (`test_gates`, `test_search`) — POSIX shell, its own spec.

---

## 2. Structural decisions

**D1 — Threads, not `asyncio`.** The workload is I/O-bound (99% of wall-clock time waiting
on the LLM and subprocesses). A thread blocked in `urlopen` costs next to nothing. `asyncio`
would require rewriting `AgentLoop`, `LLMClient`, `compaction`, `runners`, `spawn_team` and
every tool function, and erasing the `Spend._lock` + `ThreadPoolExecutor` design that has
just stabilized. See ADR-0012.

**D2 — The TUI is a presentation layer. It never imports from `kernel/`.** It consumes
`AgentSession` and the `Channel` (both in `orchestrator/`), and subscribes to the
`EventLog`. Same discipline as the Langfuse exporter (ADR-0011).

**D3 — `AgentSession` is the live session.** A new class in `orchestrator/session.py` that
owns the `messages` list (survives between inputs), an `AgentLoop` of the `manager`
profile, the `cancel` (threading.Event), the `steering` (queue.Queue) and the `on_chunk`.
`send(texto)` runs until it settles or the cancel fires. Today's `AgentLoop.run()` stays
untouched for headless.

**D4 — Hybrid execution: live loop + gates at settle.** It is the
`IMPLEMENT→VALIDATE→CORRECT` logic of `machine.py`, but triggered by *the agent settling*
instead of fixed states, and only when there was a mutation. Bounded by
`budget.max_correction_loops`.

**D5 — Streaming is additive in `LLMClient`.** `complete(..., on_chunk=None)` — `None` is
today's path. A callable switches on `"stream": true` + `stream_options.include_usage`. The
parser assembles `content` (→ `on_chunk` per delta) and `tool_calls` (accumulated, with no
callback per fragment) and returns the same `LLMReply`.

**D6 — `prompt_toolkit`/`rich` go into the `[interactive]` extra, not into
`dependencies`.** The headless/CI path keeps **zero dependencies** outside the stdlib. `hx`
without the extra prints the installation instruction and exits.

---

## 3. Wiring architecture

```
  thread principal (TUI)                     thread worker (agente)
  ──────────────────────                     ──────────────────────
  prompt_toolkit PromptSession               AgentSession.send(texto)
    + patch_stdout()                           └─ AgentLoop(manager,
    · input sempre viva                              cancel=Event,
    · keybindings                                    on_chunk=fn,
        │                                             steering=Queue)
        │  submeter (ocioso)  ── start ──────────►    for i in iterações:
        │  submeter (ocupado) ── steering.put ──►       cancel.is_set()? → interrupted
        │  Ctrl+C ── cancel.set() ──────────────►       spend.check(budget)
        │                                               compaction?
        ▼                                               drena steering → [steering] user
  console.print(render(...))  ◄── Channel ────         llm.complete(on_chunk) → chunks
    (worker imprime sob patch_stdout)         ◄──      tool_calls → EventLog → subscriber
                                              ◄──      (settle) → run_gates() se mutou
```

A single `EventLog` with two possible subscribers: the Langfuse exporter (SPEC-0002, if
`[observability].enabled`) and the TUI *bridge* (pushes `rec` into the `Channel`).

---

## 4. What changes, per file

| File | Change | Risk |
|---|---|---|
| `harness/kernel/llm.py` | `complete(..., *, on_chunk=None)`. With a callable: `stream:true` + `stream_options.include_usage`, an SSE parser that assembles `content` and `tool_calls`, estimated `usage` fallback. | **medium** — streaming parser with fragmented tool_calls |
| `harness/kernel/loop.py` | `__init__(..., cancel=None, on_chunk=None, steering=None)`. `cancel.is_set()` at the top of the iteration → `AgentResult(reason="interrupted")`, `messages` preserved. `steering` drained at the boundary → `{"role":"user","content":"[steering] "+m}`, emits `steering_injected`. `on_chunk` passed on to `complete`. `self.mutated: bool` set when a `mutates=True` tool runs. | low — new conditions at existing points |
| `harness/orchestrator/session.py` | **New.** `AgentSession` (owns `messages`, runs `send()`, orchestrates gates at settle) + `Channel` (`queue.Queue` wrapper + message types). | medium — it is the new central piece |
| `harness/orchestrator/machine.py` | `Orchestrator` gains `open_session() -> AgentSession` reusing `runner_for`/`with_eager_skills`/`registry`. `run()`/`run_agentic()` untouched. | low |
| `harness/tui/__init__.py` | **New.** empty/re-export. | — |
| `harness/tui/app.py` | **New.** `run_tui(cfg, initial_task=None)` — opens `AgentSession`, registers the `EventLog`→`Channel` *bridge* (`lambda rec: channel.put(("event", rec))`) as a subscriber, `PromptSession`, render loop, keybindings, management of the worker threads. | medium — UX |
| `harness/tui/render.py` | **New.** `event_to_renderable(kind, payload) -> RenderableType`. Pure functions. | low |
| `harness/cli.py` | `hx` with no subcommand and no `--headless` → `run_tui`. `hx "texto"` → seed. `run`/`check`/`doctor` kept. `--headless` on the root parser. | low |
| `pyproject.toml` | `[project.optional-dependencies] interactive = ["prompt_toolkit>=3", "rich>=13"]`. | — |
| `docs/adr/ADR-0012-*.md` | **New.** | — |
| `README.md`, [Gaps and triggers](../concepts/lacunas-e-gatilhos.md) | "Interactive mode" section; Steering → Closed; queue SPEC-0004/0005/0006. | — |

---

## 5. New contracts

### `LLMClient.complete(messages, tools=None, model=None, *, on_chunk=None)`

- `on_chunk=None` → identical to today.
- `on_chunk: Callable[[str], None]` → the body gains `"stream": true` and
  `"stream_options": {"include_usage": true}`. Reads the SSE response (`data: {json}\n\n`,
  ends with `data: [DONE]`). For each chunk:
  - non-empty `choices[0].delta.content` → `on_chunk(content)` and accumulate.
  - `choices[0].delta.tool_calls[i].function.arguments` → concatenate by index `i`
    (partial fragments); `.id`/`.name` arrive in the first fragment of each `i`.
  - final chunk with `usage` → use it. **Absent** → estimate
    `output_tokens ≈ len(texto_acumulado)//4`, `input_tokens = 0`, emit a
    `usage_estimated` event in the log. `cost_usd` computed the same way (from `[prices]`).
- Return: the same `LLMReply(content, tool_calls, raw, usage, provider)`.
- `LLMError` on any connection/HTTP failure, as today.

### `AgentLoop.__init__(..., cancel=None, on_chunk=None, steering=None)`

- `cancel`: an object with `.is_set() -> bool` (a `threading.Event`). Checked at the top of
  each iteration, right after `spend.check`. Set → `return AgentResult(False,
  "interrompido pelo usuário", i, "interrupted")`; `self.messages` stays on the object.
- `steering`: `queue.Queue[str]`. Before assembling the next turn, `while not
  steering.empty(): messages.append({"role":"user","content":"[steering] "+q})` and
  `log.emit("steering_injected", text=q[:200])`.
- `on_chunk`: passed on to `self.llm.complete`.
- `self.mutated`: `False` at the start of `run()`, becomes `True` when `_execute_tool_call`
  runs a tool with `mutates=True`.
- `run()` now stores `self.messages = messages` (today it is local) so the `AgentSession`
  can continue from where it stopped.

### `AgentSession` (`orchestrator/session.py`)

```python
class AgentSession:
    def __init__(self, orch: Orchestrator): ...
    messages: list[dict]              # vivo entre send()
    cancel: threading.Event
    steering: queue.Queue[str]

    def send(self, text: str) -> SendResult:
        """Anexa {role:user, content:text}, roda o AgentLoop do 'manager' até
        assentar OU cancel disparar. Se assentou e loop.mutated: roda run_gates();
        gate falho → injeta '[validação falhou] <feedback>' e re-roda, até
        budget.max_correction_loops. Devolve SendResult(outcome, gate_report)."""
```

`SendResult.outcome ∈ {settled, interrupted, halted_budget, halted_max_corrections}`.

### `Channel` (`orchestrator/session.py`)

A thin wrapper of `queue.Queue`. Items: `("event", rec)`, `("chunk", str)`,
`("send_result", SendResult)`. The TUI drains; the worker/`EventLog`-bridge puts.

---

## 6. Hybrid execution — the cycle of a `send()`

```
send("adiciona validação de e-mail no cadastro")
 │
 ├─ messages.append({role:user, content:...})
 ├─ loop: AgentLoop(manager).run(...) até settle | cancel
 │    · streaming de prosa → Channel("chunk")
 │    · tool_calls (grep/read/edit/run_command/delegate/spawn_team) → EventLog → Channel("event")
 │    · fronteira de turno → drena steering
 │
 ├─ settle. loop.mutated?
 │    ├─ não → SendResult("settled"); volta ao prompt
 │    └─ sim → run_gates(cfg.gates, project_root)  [na thread worker]
 │             ├─ passou → SendResult("settled")
 │             └─ falhou E correções < max_correction_loops:
 │                  messages.append({role:user, content:"[validação falhou]\n"+feedback})
 │                  correções += 1 ; volta ao loop
 │             └─ falhou E esgotou → SendResult("halted_max_corrections", report)
 │
 └─ TUI mostra resumo (outcome, gasto, gates) e volta ao prompt
```

`commit` (a tool of the `manager`, ADR-0006) keeps its own guarantee — it runs `run_gates`
internally and refuses if it fails, regardless of what the session did. The `reviewer`
remains the `manager`'s choice via `delegate`/`spawn_team`.

---

## 7. Steering

| Action | Mechanics | Effect |
|---|---|---|
| **Ctrl+C** (agent running) | keybinding → `session.cancel.set()` | The loop returns `interrupted` at the top of the next iteration. Never cuts a tool call in the middle. `messages` intact. TUI: `⏸ interrompido`. The next `send()` continues. |
| **Ctrl+C** (idle) or **2× within ~1s** | — | Exits the TUI (`patch_stdout` restored, `session.cancel.set()` to be safe). |
| **Enter with the agent running** | `session.steering.put(texto)` | TUI shows `⏳ na fila: <texto>`. Injected as `[steering] <texto>` at the next boundary. The agent does not stop. |
| **Enter while idle** | `session.send(texto)` in a new worker thread | — |

`cancel` is reused on each `send()` (`.clear()` at the start). The `steering` persists in
the session (a single queue).

---

## 8. The TUI

### Render (`render.py` — `event_to_renderable`)

| kind / flow | Renderable |
|---|---|
| `chunk` | text in the "assistant speaking" block, incremental |
| `tool_call` | `● {tool}  {args resumidos}` (dim, 1 line) |
| tool result | indented, dim, ≤2 lines, truncated |
| `agent_start` (depth>0) | `↳ {agent}  «{task}»` |
| `llm_call` | spinner + `· {agent} · iteração {i}` (transient) |
| `steering_injected` | `→ [steering] {text}` |
| `validation` | panel `sintaxe ✓  lint ✓  testes ✗` |
| `budget_warning` | yellow `⚠ {limit} — ${usd} estimado` |
| `budget_stop` / `halted_*` | red, with the reason |
| `send_result` | compact summary: outcome, spend (`spend.to_dict`), gates |

### Keybindings

`Enter` send/queue · `Alt+Enter` new line · `Ctrl+C` interrupt (2× = exit) ·
`Ctrl+D` exit (empty line) · `Ctrl+L` clear scrollback · `↑`/`↓` history
(`~/.hx/history` via `FileHistory`).

### CLI

`hx` → TUI · `hx "texto"` → TUI + seed · `hx --headless "texto"` / `hx run "texto"` →
today's headless · `hx check` / `hx doctor` untouched. Without `prompt_toolkit`/`rich`
installed, `hx` (TUI) prints `pip install -e ".[interactive]"` and exits with code 1.

---

## 9. Dependencies

`pyproject.toml`:

```toml
[project.optional-dependencies]
dev = ["pytest>=8", "ruff>=0.6", "mypy>=1.11"]
observability = ["langfuse>=2,<4"]
interactive = ["prompt_toolkit>=3", "rich>=13"]
```

Both pure Python, with no C extension. `[project.dependencies]` remains `[]`.

---

## 10. Tests

| Unit | How |
|---|---|
| `AgentSession` (`test_session.py`) | headless `FakeLLM` — `send()` accumulates `messages`; `cancel` after a tool call → `interrupted` without re-running; `steering.put` in the middle → `[steering]` in `messages`; fake gate fails → re-runs, runs out at `max_correction_loops` |
| `LLMClient` streaming (`test_llm_http.py` +) | fake SSE server — `on_chunk` called per `content` delta; fragmented `tool_calls` assembled; final `LLMReply` equal to the non-streaming one; **stream with no `usage` → `usage_estimated` + run ok** |
| `Channel` (`test_session.py`) | put/get, types |
| `render.py` (`test_render.py`) | `Console(file=StringIO)` — each kind → expected substring |
| `tui/app.py` (`test_tui_app.py`) | `prompt_toolkit.input.create_pipe_input()` + `DummyOutput` — keys → `send`; Ctrl+C → `cancel.set()`; typing with a live worker → `steering.put` |
| headless (regression) | the current 112 tests pass without editing assertions (C11) |

The whole suite runs offline, without a TTY, without the `interactive`/`observability`
extras installed (the streaming tests use an `http.server` server; the TUI tests use pipe
input — none of them really imports `rich`/`prompt_toolkit`… **except** `test_render.py` and
`test_tui_app.py`, which are marked to skip if the extra is not installed —
`pytest.importorskip`).

---

## 11. ADR-0012 — Interactive mode (TUI)

It records: threads-not-asyncio and the I/O-bound reasoning; the TUI as presentation that
never imports `kernel/`; `AgentSession` in `orchestrator/`; hybrid execution (live loop +
gates at settle); steering = clean Ctrl+C + queue; headless preserved behind `--headless`;
`prompt_toolkit`/`rich` in an extra, `[dependencies]` stays empty. Closes the **Steering**
gap in the `ROADMAP`; triggers **Own presentation layer**.

---

## 12. Known risks

| Risk | Mitigation in this spec | Future mitigation |
|---|---|---|
| The streaming parser diverges from what CLIProxy emits (fragmented tool_calls, `usage`) | `test_llm_http.py` pins the contract with a fake server; estimated `usage` fallback; spike in Task 1 against the real proxy | per-provider matrix when a 2nd one comes in |
| `patch_stdout()` + worker thread scrambles the output | Aider has used this exact pattern in production for years; rendering only on the main thread via `Channel`, the worker only does `Channel.put` | — |
| Ctrl+C during a tool's subprocess (`pytest` in a `run_command`) does not interrupt the subprocess | `cancel` only acts at the iteration boundary — the subprocess finishes, then the loop stops. Documented. | a per-tool timeout already exists; propagated SIGINT as a future trigger |
| A live `AgentSession` accumulates `messages` without limit | compaction (ADR-0007) already runs inside the `AgentLoop` — it applies to the session the same way | session summary in a file (short term, if needed) |
| The TUI becomes the usual untestable path | pure `render.py` + `create_pipe_input`/`DummyOutput` cover the wiring; fine UX is manual | — |
| Two quick Ctrl+C vs. one legitimate Ctrl+C | explicit ~1s window; the 1st always interrupts the agent, the 2nd only exits if within the window | configurable if it gets annoying |

---

## 13. Spec queue (updates the ROADMAP)

| Spec | Theme | Depends on |
|---|---|---|
| **0003** (this one) | Interactive TUI mode | — |
| 0004 | Global→project config cascade + MCP | — |
| 0005 | Plugins (bundle of skills+agents+hooks+mcp) | 0004 |
| 0006 | Long-term memory (`<projeto>/.ai/memory/`, Akita `ai-memory` via MCP) | 0004; trigger "same error 3×" |
| — | Session resumption after a crash (`state.json` read) | its own trigger (a long run goes down) |
| — | Fix the 6 POSIX failures on Windows in `gates.py`/`search.py` | its own spec |
