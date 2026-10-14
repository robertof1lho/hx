# ADR-0008: Intercepting hooks

- **Status:** accepted
- **Date:** 2026-08-31

## Context

Comparing with Pi (ADR-0007), a second gap remained: extensions that
*intercept and modify* behavior — not just observe it. The `hx` `EventLog` is
write-only; Pi has lifecycle events (`tool_execution_end`, `turn_end`,
`agent_settled`) that extensions can truly intercept, with their canonical
example being a "permission gate" (`protected-paths.ts`).

## Decision

Two small primitives, not a generic "hook that does anything" API:

- **Filter** (`run_filter`/`notify`): receives a payload, may return a
  transformed version — chains hooks in registration order. `notify` is the variant for
  hooks that only react (side effect), ignoring the return value.
- **Gate** (`check_tool_call`): specialized in the highest-value event —
  `before_tool_call` can DENY or MODIFY a call before it exists. It returns
  `ToolCallDecision(allow, arguments, reason)`. A denied call **never reaches
  `tools.call`** — the reason becomes the text that goes back to the model, the same philosophy of
  "an error is return text" already established in the rest of the harness.

**Hooks are code, not data — and that matters for trust.** Unlike
skills/agents (inert markdown), a hook is a Python module discovered in
`.ai/hooks/*.py`, executed with the process's full privilege via
`importlib.util.exec_module`. This multiplies the blast radius of pointing the
harness at an untrusted repository. `[hooks].enabled = false` turns off
loading entirely — an explicit kill switch, not a buried detail.

**Built-in example: `protected_paths.py`.** Blocks `write_file`/`edit_file` on
paths such as `config.toml`, `.env*`, `docs/adr/*` — covering exactly what the
`run_command` allowlist does NOT cover (it is for the shell; write/edit do not go through
it). It is the same pattern Pi cites as the canonical extension example.

## Where it enters the AgentLoop

```
budget.check() → compactação? → BEFORE_LLM_CALL (filtro) → llm.complete()
→ AFTER_LLM_REPLY (filtro) → [sem tool_calls: AGENT_DONE + AGENT_SETTLED, fim]
→ para cada tool_call: check_tool_call() → negado? bloqueia sem executar
                                          → permitido? tools.call() → AFTER_TOOL_CALL (filtro)
```
`AGENT_SETTLED` fires on the three exit paths (done, budget exceeded,
maximum iterations) — it means "the loop ended", regardless of the reason, mirroring
Pi's definition.

## Consequences

**Easy:** a new hook is a file — no harness code changes. Tested
structurally (`test_hooks.py`): the vetoed tool is never actually called;
it is not a "seems to work".

**Hard:** hooks execute arbitrary code — there is no sandboxing of the hook itself
(unlike what ADR-0009 does for the tools). If that becomes a real
problem, the trigger is clear: sandbox hook loading too, not just
tool execution.
