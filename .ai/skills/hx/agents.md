# Creating or changing an agent profile

A profile is one Markdown file: frontmatter the loader parses, then the system prompt.

## Where it goes (later layers win by name)

1. built-in defaults shipped with hx (always present)
2. `.hx/lib/agents/` — the release pinned by `hx init`
3. `~/.hx/lib/agents/` — the user's own, every project
4. `.ai/agents/` — the project's, versioned
5. `.agents/` — local customisation, not versioned

To change a default for one project, copy it to `.ai/agents/<name>.md` and edit the copy.

## Frontmatter

| Key | Meaning |
|---|---|
| `name` | identifier used by `delegate`/`spawn_team` and workflows (`main`, `reviewer` are required by `implement`) |
| `description` | one line: what it does, its boundary and a "Use when" clause; the manager picks agents by it (`hx wiki lint` applies the skill rules for `name` and `description`) |
| `model` | optional; empty means `[models].main`. Reviewers use a different model family from the implementer (ADR-0013) |
| `tools` | comma list; only these reach the agent. Read-only roles get no `write_file`/`edit_file` |
| `network` | `none` (default) or `open`; `web_fetch`/`web_search` require `open` |
| `eager_skills` | skills loaded into the prompt up front; others stay in the catalog for `skill_open` |
| `max_iterations` | loop limit; small for narrow roles (reader 10), larger for orchestrators |
| `authority` | `true` only for the orchestrator: may run or authorize destructive actions in auto mode |
| `final_verdict` | `true` gives one tool-less final turn at the limit (reviewers) |
| `require_completion` | `true`: the agent ends only through `complete_task{summary}` |

## Body

Follow `.ai/PROMPTING.md`: **Role**, **Inputs**, **Process**
(numbered, each step with a completion criterion), **Tools** (one line per tool in the
frontmatter), **Output** (exact shape, protocol tokens, language), **Boundaries**.

## Procedure

1. Check whether an existing profile plus a skill covers the need; a new profile is for a new
   role (different tools, model or boundary), a new skill is for a new procedure.
2. Write the file; least privilege in `tools` and `network`.
3. `hx doctor` lists it under `agentes:`; a frontmatter error fails loudly there.
4. Exercise it on a small task (`hx run --agentic` with an assignment that needs it) and read
   the trace with `run_inspect`/`hx_inspect`: did it use the tools you expected, stop where the
   Process says, and return the Output shape?
5. When it becomes part of the project, record why in the wiki (concept or ADR).

Workers (`.ai/workers.toml`, ADR-0016) are profiles run as a separate sandboxed process with
declared read/write paths and commands; use one when the agent must be fenced by the kernel,
not only by its tool list.
