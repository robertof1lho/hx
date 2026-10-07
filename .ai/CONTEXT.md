# Glossary of the `hx` project

> Maintained by the `modelo-de-dominio` skill. Short and specific to this repository. Terms the
> code uses in Portuguese keep their Portuguese name, followed by the English meaning.

## Perfil (agent profile)
A `.md` file with frontmatter in `.ai/agents/` that declares an agent role: `model`, `tools`,
`runtime`, `eager_skills`, `max_iterations`, and a prompt body. Data, not code.

## Runtime
How a profile is executed: `model` (our `AgentLoop`, paid per token) or
`claude_agent`/`claude_api` (`claude -p`; Claude Code runs the loop, `src/kernel/runners.ts`). No
profile in this repository uses them: every model comes through the CLIProxy (ADR-0010, ADR-0013).

## Eager vs. lazy skill
Eager: the skill body is appended to the system prompt when the profile is built (`eager_skills`
in the frontmatter); required for `runtime=claude_agent`, which has no `skill_open` tool. Lazy:
only name + description enter the catalog; the body is read on demand with `skill_open`. See
ADR-0002 and ADR-0005.

## Workflow and phase
A workflow is a state machine the orchestrator runs; the LLM only acts inside a phase.
`implement`: IMPLEMENT → VALIDATE (gates) → CORRECT ↺ → REVIEW → CORRECT ↺ → DONE. `spec`: DRAFT
(curator) → VALIDATE → CORRECT ↺ → REVIEW → DONE. The agentic mode (`--agentic`) is not a
workflow: the `manager` runs the gates and the review itself and closes with `commit`.

## Portão (gate)
A deterministic validation command (tests, `tsc`, lint, `wiki-regressao`, `escopo-docs`,
`spec-completa`). Gates decide whether a phase passed; the model never does.

## Revisor (reviewer)
The independent `reviewer` profile, on a model family different from the coder's. It judges the
diff against the task's `Criteria` and the project standards; its first line is `APPROVED` or
`REJECTED`.

## Task (tarefa) and Criteria (acceptance criteria)
A task in the `docs/templates/TAREFA.md` format, with English headings (`Goal`, `Context`,
`Scope`, `Criteria`, `Done when`, `Report`). The `Criteria` table
(`| # | Criterion | How to verify |`) is the definition of done; `Scope` (`Change`, `Read`,
`Keep`) is the write perimeter.

## Worker
A sandboxed subset of a profile declared in `.hx/workers.toml` (older projects: `.ai/workers.toml`): read/write paths, tools, allowed
commands and skills, run under `ai-jail` without network (ADR-0016, SPEC-0011).

## Ferramenta (tool)
One pure function plus a JSON schema in the run's `ToolRegistry` (`src/tools/`). A profile or a
worker only gets the tools it lists, intersected with the vanilla profile and the project policy
(ADR-0016, ADR-0028). Tools never throw into the loop: an error comes back as text prefixed
`ERROR:` or `BLOCKED:`. `mutates: false` declares a read-only tool; third-party output (MCP, LSP)
comes back inside `<untrusted_tool_output>`.

## Servidor LSP (LSP server) and `[[lsp.servers]]`
A language server process declared per stack in `[[lsp.servers]]` of the project config
(`name`, `command`, `args`, `env`, `languages`, `root_uri`, `timeout_s`). It backs the read-only
tools `lsp_definition`, `lsp_references`, `lsp_hover` and `lsp_diagnostics` (SPEC-0017,
ADR-0029). It runs outside the jail, starts on the first call of a run, one process per entry,
is kept by the `Orchestrator` (`lspHub`, like the `McpHub`) and dies at the end of the run. No
entry covering a file's extension means a deterministic `ERROR`, never a fallback.

## Wiki
`docs/` treated as a compiled knowledge base maintained by agents (the "LLM wiki" pattern):
immutable raw sources in `docs/raw/`, compiled pages, and the schema `docs/WIKI.md`. It has a
generated index and log and a deterministic lint (`hx wiki lint`). See ADR-0019.

## Fonte bruta (raw source)
External source text recorded by `hx wiki ingest` in `docs/raw/` with its `sha256`. Never edited;
corrections go into the compiled page that cites it.

## Curador (curator)
The `curator` profile (`.ai/agents/curator.md`), the agent that maintains `docs/`. In the `spec`
workflow it runs as the `wiki-curator` worker (`.hx/workers.toml`, as in every project created by
`hx init`): `write_paths = ["docs/**"]`, no `run_command`, no network, skill
`wiki`. The enforcement is the workflow's `escopo-docs` gate, which fails the run if anything
outside `docs/` changed since the start. Other profiles propose; the curator writes to `docs/`.
The human gate is still the PR review.

## Cota vs. dólar (quota vs. dollars)
Through the CLIProxy the real spend is subscription quota, not dollars: the report's `usd` is an
estimate from `[prices]` (`usdKnown` says whether every model had a price). Hard caps are
`max_usd`, `max_tokens` and `max_subscription_calls` per provider in `[budget]` (ADR-0013).
