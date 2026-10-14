---
name: hx-configuring-projects
description: Configure hx for a project in .hx/config.toml - gates and allowed commands that work inside the jail, on_edit feedback, LSP and MCP servers, hooks, fallback models, permission mode and budget - then prove it with hx doctor, hx check and one run. Use when setting up hx after hx init; when a tool, gate or server silently fails to reach agents; when editing .hx/config.toml.
audience: operator
---
# Configuring an hx project

`.hx/config.toml` is read once at startup and fails closed on an invalid entry, but several
settings fail silently in effect: an `lsp_*` or `mcp__…` tool without a working server drops
out of every profile, and a gate that needs the network fails only inside the jail. A setting
counts as working when it shows up in `hx doctor` and in a run's trace, not when it parses.

## Steps

1. **Baseline.** Run `hx doctor` (in the hx source checkout:
   `bun --env-file=.env run src/cli.ts doctor`). Done when you have its output and exit code;
   every `hx doctor: …` line on stderr is a failure to fix or to report.
2. **Backend.** `[operations] backend` defaults to `jail` (ai-jail, fails closed when missing).
   Every command in the jail runs with `--no-network` (loopback still works). `local` is an
   explicit opt-out that the report flags as `unsandboxed_run`; prefer making the gates
   offline. Done when the backend is chosen and the reason is a comment next to it.
3. **Gates.** `[[validation.gates]]` with `name`, `cmd`, optional `enabled`; order them cheap
   to expensive, since a run stops at the first failing gate (`hx check` runs them all). Run
   `hx check`: it executes every gate through the configured backend, so a gate that downloads
   or calls an external service fails here as it would in a run. Done when `hx check` exits 0
   on a clean tree.
4. **Allowed commands.** Without `[tools] allow_commands` the agents get
   `git status`, `git diff`, `git add`, `git commit`, `ls`, `cat` plus every gate `cmd`. An
   explicit list replaces that default, gates included, so add the gate commands agents need to
   rerun. Entries match by token prefix; a generic shell or interpreter entry (`bash`, `sh`,
   `python`) turns the allowlist into a formality. Done when every gate command is allowed and
   no entry runs arbitrary code.
5. **Edit feedback.** `[validation] on_edit = ["<cmd>", …]` runs after each successful
   `write_file`/`edit_file`, through the backend, with a 30 s cap and the first 2000 characters
   appended to the tool result. Use only commands that finish in a few seconds (an incremental
   typecheck, a linter on one file): the cost is paid on every write. Done when one edit in a
   run shows the `[on_edit]` block.
6. **Language servers.** `[[lsp.servers]]` with `name`, `command`, `args`, `languages`
   (extensions such as `".ts"`, one server per extension), optional `initialization_options`,
   `root_uri`, `timeout_s`, `ready_timeout_s`. `hx init` writes a commented example per
   detected stack; the binary is the operator's to install. The server starts on the first
   call, outside the jail. The default profiles already list `lsp_*`; a worker needs them in
   `.hx/workers.toml` (`hx-creating-agents`). Done when doctor's `lsp:` line names the server
   with no warning beneath it.
7. **MCP servers.** `[[mcp.servers]]` with `name` (letters, digits, `-`, up to 32), exactly one
   of `command` (stdio, with `args`, `env`) or `url`, optional `timeout_s`. The tools become
   `mcp__<name>__<tool>` and reach only profiles that list them (or `mcp__<name>__*`); a server
   that fails to start emits `mcp_server_failed` and its tools vanish. `[mcp]` limits
   (`max_session_usd`, `max_workflow_calls`) govern hx's own MCP server sessions, not these.
   Done when doctor's `mcp clientes:` line reads `ok, N ferramentas` for each server.
8. **Hooks.** `[hooks] enabled` governs the interceptive hooks in `.ai/hooks/*.ts`, which run
   with the hx process's full privileges and default to on: set `enabled = false` in a
   repository you do not trust. `[[hooks]]` entries (`event`, one of `command` or `url`,
   `timeout_s`) only observe `session_start`, `session_end`, `pre_compact`, `post_compact`,
   `subagent_start`, `subagent_stop`, `run_end`; a failure becomes `hook_failed` and the run
   continues. TOML cannot hold `[hooks]` and `[[hooks]]` in one file: choose one form. Done
   when the chosen form parses and doctor is clean.
9. **Models, fallback, permission, budget.**
   - `[fallback_models]`: each value is a list; quote names with a dot (`"gpt-5.6-terra"`).
     Fallback fires on 429, 5xx after retries, connection errors, an exhausted quota and a
     model the proxy no longer serves; other 4xx errors stay fatal. Every chain member must be
     served by the proxy: doctor's `modelo:` failures name the missing ones.
   - `[permissions] mode = "strict"` (default) or `"auto"` (destructive commands only for the
     `manager` or with its `authorize`; audit with `hx authorizations`).
   - `[budget]` and `[budget_agentic]`: hard caps (`max_*`, 0 = off) and soft warnings
     (`warn_usd`, `warn_tokens`); `max_idle_seconds` ends a silent run as `halted_idle`.
   - `[context] exploration_nudge_after` / `exploration_stop_after`: reads without a write;
     `exploration_nudge` (`"tool_result"` default, or `"user_message"`) is how the nudge arrives.

   Done when doctor reports no failure and the `modelos:` and `tempo:` lines match intent.
10. **Prove it in a run.** A short `hx run` that should use the new piece, then in
    `.ai/runs/<id>/`:
    `jq -c 'select(.kind=="tool_call" and (.tool|test("^(lsp_|mcp__)"))) | {seq, agent, tool}' events.jsonl`.
    Done when the tool, gate or hook appears in the trace.

## Report

Each section changed, the doctor line or trace `seq` that proves it, and what was left off with
the reason (a missing binary, a gate that still needs the network).
