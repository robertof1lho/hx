# SPEC-0004 — Context hygiene and cheap feedback

- **Status:** implemented on 2026-10-01 (adapted to TS): D1–D6 in T3a, D7–D9/D11 in T3b + closing, D10/D12 in T5; lint by `biome` in place of `ruff`
- **Date:** 2026-09-02
- **Origin:** `docs/research/RESEARCH-0003-arquitetura-decode-vs-hx.md` (items C1, C2, C4,
  C5, C12, C19) + a defect found in the manual QA of SPEC-0003.
- **Scope:** four context/feedback improvements that **require no new dependency or
  infrastructure**, plus a batch of fixes against already accepted ADRs. Nothing here adds
  a component to the harness: everything fits in files that already exist.

---

## 1. Goal

SPEC-0003 created long interactive sessions. A long session accumulates tool output in the
history much faster than a headless run — and the only answer `hx` has today is the LLM
compaction of ADR-0007, which costs an extra call and only fires at the ceiling. What is
missing is the cheap step: **elide tool output that has already served its purpose, without
calling any model.**

In the same move, four cheap things the research exposed: the compaction summary has no
structure, a skill's file manifest is unusable (paths relative to the skill folder, which
the agent does not know), there is no automatic feedback after a code write, and three
observable defects against already accepted ADRs.

**What this spec deliberately does NOT do:** adopt LSP (`ty` + JSON-RPC), auto-extracted
memory, `--resume`, permissions ask/deny. All of them have a named trigger in the ROADMAP
and **none has fired** — see §7.

### Acceptance criteria (verifiable)

| # | Criterion | How to verify |
|---|---|---|
| D1 | Microcompaction elides tool output **without calling an LLM** | `test_microcompaction.py`: `spend.llm_calls` unchanged before/after |
| D2 | Microcompaction never separates a `tool_call` from its `tool_result` | the same structural validator as ADR-0007, applied to the output of `microcompact()` |
| D3 | Head (system + original task) and tail (`keep_last_turns`) intact | `test_microcompaction.py` compares the identity of the preserved messages |
| D4 | Microcompaction is idempotent | running it 2× produces the same result; the placeholder is not re-elided |
| D5 | The assistant's `tool_call` survives the elision (the agent can re-run it) | `test_microcompaction.py`: `messages[i]["tool_calls"]` preserved |
| D6 | The compaction summary asks for the 6 sections | `test_compaction.py`: `_SUMMARIZER_SYSTEM` contains the 6 labels |
| D7 | `skill_open` returns paths the agent can open | `test_skills.py`: every manifest path exists from the `project_root` |
| D8 | Writing a `.py` with a lint error appends a diagnostic to the tool result | `test_hook_diagnostics.py` with real `ruff` |
| D9 | Clean file / `ruff` absent → result unchanged | same, two cases |
| D10 | Ctrl+C empties the steering queue | `test_session.py`: `steering.put` → `cancel.set()` → `send()` does not see the text |
| D11 | `commit` and the gates run through the configured `Operations` | `test_agentic_tools.py` / `test_gates.py` with a fake `Operations` capturing commands |
| D12 | An exception in the TUI turn becomes an error line, not a traceback | `test_tui_app.py`: `session.send` raises → error `SendResult` in the `Channel`, thread alive |

### Out of scope (with a named trigger — see §7)

LSP (`ty`), auto-extracted `MEMORY.md`, memory compression, recursive discovery of
`AGENTS.md`, user-invocable-only skills, `/clear`, follow-up queue (Alt+Enter),
events as dataclasses, `--resume`, gVisor/microVM, Modal, permissions ask/deny,
evals layer, `AgentDeps` as a single object.

---

## 2. Structural decisions

**E1 — Microcompaction is deterministic; compaction is semantic.** ADR-0007 decided that
"the trigger is deterministic; what to do with the excess uses an LLM". This spec adds a
step **before** it, where not even the excess needs an LLM: a tool's output has already
been consumed by the following turn, and its *input* remains in the history — so eliding
the `content` loses no recoverable information. It is the most literal possible application
of "LLM only when it adds value".

**E2 — Elide, never remove.** The `tool` message stays in the history, with the same
`tool_call_id` and `name`; only the `content` becomes a placeholder. This is what keeps the
`tool_call`/`tool_result` pairing intact by construction (D2), without needing a turn
boundary for the elision — unlike the cut of full compaction.

**E3 — Cheap feedback comes in through a hook, not through the kernel.** The core value of
the "Diagnostics Enricher" (Decode's lesson 4) is appending a code error to the result of
the write, with no extra turn. `hx` already has the exact point: the `AFTER_TOOL_CALL`
filter (ADR-0008) receives the result and can transform it. The enricher becomes a file in
`.ai/hooks/`, with **zero new dependencies** (`ruff` is already a gate in `config.toml`)
and zero new components. Full LSP remains postponed (§7).

**E4 — Fixes against an accepted ADR do not wait for a trigger.** The three defects in §5.5
are not features: they are divergences between what an accepted ADR promises and what the
code does. They go along because they are cheap and because leaving them pending erodes
trust in the ADRs.

---

## 3. What changes, per file

| File | Change | Risk |
|---|---|---|
| `harness/kernel/compaction.py` | `microcompact(messages, cfg) -> list[dict]`; `needs_microcompaction(...)`; `CompactionConfig` gains `micro_threshold_tokens` and `micro_placeholder`; `_SUMMARIZER_SYSTEM` rewritten with the 6 sections | low — pure functions |
| `harness/kernel/loop.py` | after the full compaction check, `elif needs_microcompaction(...)`; and **`args=final_args` in `run_filter(AFTER_TOOL_CALL, ...)`** | low — 2 points, additive |
| `harness/skills/loader.py:67-69` | the `skill_open` manifest now emits paths relative to the `project_root`, not to the skill folder | low |
| `harness/tools/agentic.py:36-41` | `git add`/`git commit` go through `Operations` instead of a direct `subprocess.run` | **medium** — changes the `commit` contract |
| `harness/validation/gates.py:54` | `run_gates` accepts an optional `Operations`; local `run_shell` becomes the default | **medium** — `run_gates` is called from 4 places |
| `harness/orchestrator/session.py:71` | `send()` drains `self.steering` after `cancel.clear()` | low — 3 lines |
| `harness/tui/app.py:64-68` | `_run_send` catches the exception and emits an error `SendResult` through the `Channel` | low |
| `harness/tools/__init__.py` | `Tool.dangerous`: honor or remove (§5.5.3) | low |
| `.ai/hooks/diagnostics.ts` (born as `diagnostics.py`, tag `v0-python`) | **New.** Post-write lint enricher | low — can be switched off by `[hooks].enabled` |
| `config.toml` | `[context].micro_threshold_tokens`; the block's comment | — |
| `docs/adr/ADR-0014-*.md` | **New.** Microcompaction + enricher via hook | — |
| `README.md`, `ROADMAP` | compaction section updated; items closed | — |

---

## 4. New contracts

### `needs_microcompaction(last_input_tokens: int, cfg: CompactionConfig) -> bool`
`cfg.enabled and cfg.micro_threshold_tokens > 0 and last_input_tokens >= cfg.micro_threshold_tokens`

### `microcompact(messages: list[dict], cfg: CompactionConfig) -> list[dict]`

- Preserves `messages[:2]` (system + original task) by identity.
- Computes the tail with the same `turn_boundaries()` as ADR-0007 and `cfg.keep_last_turns`.
- In the **middle**, for every message with `role == "tool"` whose `content` is not yet the
  placeholder, returns a copy with `content = cfg.micro_placeholder`.
- Does not touch `assistant` messages (the `tool_calls` survive — D5), nor `user`, nor the tail.
- **Does not mutate the input list** — returns a new list, like `compact()`.
- If nothing was elided, returns the original list (the caller does not emit an event).

Default placeholder: `"[saída elidida por microcompactação — reexecute a ferramenta se precisar]"`.

### Order in `AgentLoop.run`

```
if needs_compaction(last_input_tokens, cfg):        # 200k — resumo por LLM
    messages = compact(...)
elif needs_microcompaction(last_input_tokens, cfg): # 150k — elisão sem LLM
    messages = microcompact(messages, cfg)
    if elidiu: log.emit("context_microcompacted", elided=N, before=..., after=...)
self.messages = messages   # a re-atribuição da SPEC-0003 continua valendo
```

Full first: if it fires, microcompaction is redundant in the same cycle.

### `run_filter(AFTER_TOOL_CALL, result, agent=, tool=, args=)`

`args` is new — the already resolved argument dictionary (`final_args` in
`_execute_tool_call`). Without it a hook has no way to know **which file** was written;
extracting the path from the result string would be fragile coupling to the tool's text.
Existing hooks ignore the extra kwarg.

### `run_gates(gates, cwd, timeout=300, stop_on_first_failure=True, ops=None)`

`ops=None` → local `run_shell` (today's behavior, all current tests still hold).
`ops` provided → `ops.run(cmd, timeout)`. The `Orchestrator` passes the `Operations` it has
already built.

---

## 5. The five deliverables

### 5.1 Microcompaction (RESEARCH-0003 C1)
See §4. ~25 lines in `compaction.py`, 1 config, 1 branch in the loop, 4 tests (D1-D5).

### 5.2 Summary in 6 sections (C2)
`_SUMMARIZER_SYSTEM` now explicitly asks for, in this order: **goal**,
**constraints and preferences**, **progress**, **key decisions**, **next steps**,
**critical context**. Cost ~0; it improves the re-summarizability `hx` already has for free
(the summary is a synthetic message that the next compaction re-summarizes). It keeps the
current instruction about density and "no preamble".

### 5.3 Usable skill manifest (C4)
Today (`loader.py:67-69`) the manifest lists `str(p.relative_to(s.dir))` — `<skill>/scripts/x.py`
relative to the skill folder, which the agent does not know. It now lists the path relative
to the `project_root`, with a line saying how to open (`read_file`) or run
(`run_command`). It is a usability fix to ADR-0002, not a feature.

### 5.4 Diagnostics enricher via hook (C5)
`.ai/hooks/diagnostics.ts` (born as `diagnostics.py`, tag `v0-python`), with `register(hooks, cfg)`:

- Subscribes to `AFTER_TOOL_CALL`.
- Acts only when `tool in ("write_file", "edit_file")` and `args["path"]` ends in `.py`
  and the result indicates success.
- Runs `ruff check --output-format=concise <path>` through the project's `Operations`,
  with a short timeout.
- Appends at most **10** error lines to the result, under an explicit header.
- **Silent** on a clean file, absent `ruff`, timeout or any exception — a hook that breaks
  writing would be worse than no hook at all.

It delivers most of "the cheapest feedback loop in the system" without a background
process, without JSON-RPC and without a new dependency.

### 5.5 Batch of fixes

**5.5.1 Ctrl+C does not empty the steering queue (C12).** `session.py:71` — `send()` does
`cancel.clear()` but never drains `self.steering`. Text queued before a Ctrl+C reappears in
the following turn, against ADR-0012 ("abort cleans up"). ~3 lines + 1 test (D10).

**5.5.2 `commit` and gates bypass `Operations` (C19).** `agentic.py:36-41` calls
`subprocess.run(["git", ...])` directly; `gates.py:54` uses local `run_shell`. With
`[operations].backend = ssh|container` the agent **edits remotely and validates/commits
locally** — ADR-0009 promises that "only `read`/`write`/`edit`/`bash` crosses", but
validation and commit are exactly what decides whether the remote work is any good. Fix in
§4 (D11).

**5.5.3 `Tool.dangerous` is a dead field.** Written in `shell.py:40`, read nowhere. Two
honest ways out: remove the field, or honor it (refuse without `--yolo`). The second
anticipates part of C22 (permissions), which is postponed — **removing** is what the
project's discipline calls for; when the permissions trigger fires, the field comes back
with a consumer.

**5.5.4 An exception in the TUI worker becomes a traceback (new — manual QA of SPEC-0003).**
`app.py:64-68`: `_run_send` has a `try/finally` with no `except`. An `LLMError` (proxy down,
wrong key, network) kills the thread and dumps a raw traceback into the TUI, with no error
line and no `SendResult` — observed live on 2026-09-02 with `HTTP 401 do proxy`. Catch
`Exception`, emit `SendResult("error", text=str(exc))` through the `Channel`, keep the
`finally`. `render.result_summary` gains the error case (D12).

> This is the only finding in this spec that came from a real run, not from reading code —
> record that the 151 automated tests did not catch it and the first `python -m harness`
> caught it in 30 seconds.

---

## 6. Known risks

| Risk | Mitigation in this spec | Future mitigation |
|---|---|---|
| Microcompaction elides something still needed | The `tool_call` (input) survives — the agent re-runs it. That is why Anthropic calls tool-result clearing "the lightest, safest touch" | if re-running becomes an observable pattern, raise `keep_last_turns` |
| Two thresholds confuse whoever configures them | `micro_threshold_tokens < threshold_tokens` documented in `config.toml`; `hx doctor` shows both | validate the order in `Config.load` if someone inverts them |
| `run_gates(ops=)` changes a function called from 4 places | `ops=None` preserves the current behavior; existing tests do not change | — |
| The lint enricher delays every `.py` write | short timeout; silent on failure; can be switched off with `[hooks].enabled=false` or by removing the file | cache by hash if it gets annoying |
| `commit` through `Operations` breaks the local backend | `LocalOperations.run` is already the default and is the same `run_shell` as today | validate `ssh`/`container` against real infra (still pending for `ssh`: [Known limitations](../concepts/limitacoes-conhecidas.md)) |
| Removing `Tool.dangerous` erases design intent | ADR-0014 records why it left and under which trigger it comes back | — |

---

## 7. Triggers — what NOT to build now

| Item | Trigger | State |
|---|---|---|
| LSP tool + `ty` server | `ROADMAP:30` — "changes the nature of code exploration" | has not fired; §5.4 delivers part of the value for ~1% of the cost |
| Auto-extracted `MEMORY.md` | `SPEC-0001:180` — "same error corrected in 3 different tasks" | has not fired — `hx` does not even have a corpus (it never ran `--agentic` with a real model) |
| Memory compression, `/clear` | depend on the previous one | — |
| Recursive discovery of `AGENTS.md` | pointing `hx` at a repo with >1 subproject with distinct conventions | has not fired |
| `--resume` / session log | `ROADMAP:21` — "when a long run goes down" | has not fired, but **watch it**: the TUI makes losing a session much more frequent than an hours-long crash. If it bothers us 2×, consider it fired |
| Events as frozen dataclasses | when a 3rd consumer requires the same fields with a guarantee (persistence is the candidate) | has not fired |
| Permissions ask/deny with modes | ADR-0009 — "used by someone who is not the repo owner", or unsupervised execution | has not fired; requires a bidirectional `Channel` |
| gVisor/microVM | ADR-0009 — when `container` proves insufficient | has not fired; validating `ssh`/`container` against real infra comes first |
| Follow-up queue (Alt+Enter) | reported use of "it only sees this when it finishes" | has not fired |

## 8. Spec queue (renumbered)

| Spec | Theme | State |
|---|---|---|
| 0001-0003 | wiring, CLIProxy+Langfuse, TUI | implemented |
| **0004** | **this one** | implemented |
| 0005 | Global→project config cascade + MCP | not written (was 0004) |
| 0006 | Plugins (bundle of skills+agents+hooks+mcp) | not written; depends on 0005 |
| 0007 | Long-term memory | not written; trigger has not fired |
