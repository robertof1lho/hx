---
name: hx-creating-agents
description: Create or change an hx agent profile in .ai/agents/ - frontmatter, tool list, network, model, body sections - or a sandboxed worker in .hx/workers.toml. Use when a task needs a role no existing profile covers (different tools, model or boundary); when changing a profile's tools, model or prompt; when an agent must be fenced by the kernel, not only by its tool list.
audience: operator
---
# Creating an hx agent profile

A profile is one Markdown file: frontmatter the loader parses, then the body, which becomes the
agent's system prompt. The file name is the profile name; `delegate`, `spawn_team` and the
workflows call it by that name.

## Steps

1. **Decide what really changes.**

   | Need | Do |
   |---|---|
   | a new procedure for an existing role | a skill (`hx-writing-prompts`) |
   | only a different model for a default profile | `[models.profiles] <name> = "<model>"` in `.hx/config.toml`, no copy |
   | a default adjusted for one project | copy it to `.ai/agents/<name>.md` (local only: `.agents/`) and edit the copy |
   | a new role: different tools, model or boundary | a new profile |
   | a role the kernel must fence to declared paths and commands | a worker (step 6) |

   Done when you can name what differs: tools, model or boundary.
2. **Start from the closest default.** Read-only analysis → `researcher` or `reader`; writing
   code → `implementer`; judging a change → `reviewer`; planning → `planner`; orchestrating →
   `manager`; wiki pages → `curator`. Name the role by what it does in 2–4 words, lowercase with
   hyphens, avoiding generic words like `helper`. Done when you have a starting file and a name.
3. **Write the frontmatter** with the least privilege that does the job (table below). Done
   when every tool in `tools` is one the Process uses.
4. **Write the body** in the order of `.ai/PROMPTING.md`, in English:
   1. **Role**: one paragraph: what it owns, who hands it work, who consumes its output.
   2. **Inputs**: the TAREFA headings, `<run_context>`, `<handoff>`, `note_read`, project
      instructions; take commands, paths and limits from `<run_context>`.
   3. **Process**: numbered steps, each ending on a checkable completion criterion; exploration
      has an explicit stop (for example, a quarter of the iteration budget).
   4. **Tools**: one line per tool in the frontmatter, saying when to reach for it.
   5. **Output**: the exact final message: a verdict role puts `APPROVED`/`REJECTED` alone on
      the first line; a writing role a `| # | Critério | Estado | Evidência |` table; a research
      role findings with `file:line` or URL. State the language: English when an agent reads it,
      Brazilian Portuguese when the operator does.
   6. **Boundaries**: the edge cases phrased as the behaviour to take (reversible ambiguity →
      smallest default listed as an assumption; essential ambiguity → report it pending).

   Done when all six sections are present and the body stays under 500 lines (a `## Contents`
   line when over 100).
5. **Wire a caller.** The `manager` picks workers by the `description`, so it states what the
   role does, its boundary and a `Use when` clause. Workflows call fixed names (`main`,
   `reviewer`, `planner`, `curator`). Done when a caller and the reason it picks this profile
   exist.
6. **Fence it as a worker when needed** (ADR-0016): a `[workers.<name>]` table in
   `.hx/workers.toml` with `base = "<profile>"`, `enabled`, `read_paths`, `write_paths`, `tools`,
   `allow_commands`, `network`, `skills`, `max_iterations`. Done when the policy lists only
   paths and commands the role needs.
7. **Verify.** `hx wiki lint` checks name and description; `hx doctor` lists the profile under
   `agentes:` and fails loudly on a frontmatter error. Then run a small task that needs the role
   (`hx run --agentic "<assignment>"`) and read it with `run_inspect` / `hx_inspect`
   `agent=<name>`: the tools it used, where it stopped, and whether the final message has the
   Output shape. Done when one trace shows all three. Record why the role exists in the wiki
   (concept page or ADR).

## Frontmatter

| Key | Rule |
|---|---|
| `name` | equal to the file stem; ≤ 64 lowercase letters, digits, hyphens |
| `description` | what it does, its boundary and `Use when`; ≤ 400 characters, no XML tags |
| `model` | empty = `[models].main`. Otherwise a model id served by the proxy (see `[models]` and existing profiles in `.hx/config.toml` and `.ai/agents/`): cheap model for narrow read-only roles, strongest for orchestration, a different model family from the implementer for any reviewer (ADR-0013). Give every model a chain in `[fallback_models]`; `hx doctor` warns when one has none |
| `tools` | comma list; only these reach the agent. Read-only roles get no `write_file`/`edit_file`. `lsp_*` drop silently without `[[lsp.servers]]`; `mcp__<server>__*` expands to that server's tools |
| `network` | `none` (default) or `open`; `web_fetch`/`web_search` require `open` and the loader refuses them otherwise. `run_command` never has network |
| `eager_skills` | skills loaded into the prompt up front; the rest stay in the catalog for `skill_open` |
| `skills` | the skills this profile sees in `<available_skills>`; absent = every skill except `audience: operator` ones, empty = none; a profile without `skill_open` sees no catalog (ADR-0033) |
| `max_iterations` | default 25; small for narrow roles (`reader` 10, `reviewer` 12), large for orchestrators (`manager` 60) |
| `authority` | `true` only for the orchestrator: in auto mode it may run destructive commands and gets `authorize` |
| `final_verdict` | `true` gives a verdict role one tool-less final turn at the iteration limit |
| `require_completion` | `true`: the agent ends only through `complete_task{summary}` |
| `output_schema` | a JSON Schema; the agent delivers validated JSON through `complete_task` |
