---
name: hx-orientation
description: Orient yourself in a project driven by hx, the agentic coding harness - what it is, the rules that hold everywhere, where each kind of knowledge lives and where to start. Use when a session opens in a repository with .hx/ or .ai/ (inside an hx run, from Claude Code or from Codex); when you must decide where a fact, rule or decision belongs in such a project.
audience: operator
---
# hx orientation

hx runs model agents on a repository under a sandbox (`ai-jail`, the default `jail` backend
fails closed), runs deterministic validation gates before any delivery, sends the diff to an
independent reviewer on a different model family, writes a trace per run, and keeps the
project's knowledge in an LLM wiki under `docs/`. Its design rule: few components, as much
deterministic validation as possible, a model only where it adds value; when a simpler path
needs a trigger to evolve later, record the trigger instead of building ahead.

## Where you are

| You are… | Facts about your run come from | You act through |
|---|---|---|
| an agent inside an hx run | `<run_context>` (workflow, phase, sandbox, allowed commands, gates, budget), `<wiki>`, `<handoff>` | the tools in your tool list; skills via `skill_open` |
| Claude Code, Codex or a terminal outside a run | `AGENTS.md`, `.hx/config.toml`, `hx doctor` | the `hx` CLI and the MCP control plane (`hx_start`, `hx_status`, `hx_wait`, `hx_report`, `hx_inspect`, `hx_runs`, `hx_interrupt`) |

When this skill and your tool list or `<run_context>` disagree, the tool list and
`<run_context>` win: they are generated from the real configuration.

## Steps

1. **Read the project instructions.** `AGENTS.md` at the root (Claude Code reads it through the
   `@AGENTS.md` import in `CLAUDE.md`; Codex reads it directly; hx runs inject it). Done when you
   know the repository's check command and its layer rules.
2. **Read the wiki for your area.** Outside a run: `hx wiki orient`, then `docs/index.md` (one
   line per page); inside a run the `<wiki>` block carries the catalog. Open only the ADRs and
   specs that govern the code you will touch; the entry page is
   `docs/concepts/visao-geral-e-por-onde-comecar.md` and the current state is
   `docs/concepts/estado-atual-do-hx.md` (in the hx repository itself). Done when you can name the
   ADRs and specs for your area, or know there are none.
3. **Check the setup** (outside a run only). `hx doctor` lists the backend, agents, skills,
   workers, network and pings the model proxy; in the hx source checkout it is
   `bun --env-file=.env run src/cli.ts doctor`. Without the proxy every `hx run` ends in an LLM
   error. Done when doctor reports no error, or you have reported the one it shows.
4. **Onboard once** (outside a run only). When `AGENTS.md` still has the `TODO` lines `hx init`
   writes, run `hx onboard` (`hx init` offers it at the end; plain `hx` in a folder without hx
   offers init plus onboarding): in a project with code it fills `AGENTS.md`, writes
   `docs/concepts/estado-atual-do-projeto.md` and turns the operator's answers into a backlog
   SPEC; in an empty one it interviews the operator and writes the vision SPEC, the stack ADRs and
   a scaffold task. Either way the harness configures the gates and checks the model, then hands
   off to Claude Code (`.mcp.json`, brief `.ai/onboard/claude-code.md`; `--handoff` redoes it).
   `hx onboard --gates` redoes only the gates. Done when `AGENTS.md` has no `TODO` line.
5. **Open the skill for what comes next.** Done when you have opened it or know none applies.

| Next you need to… | Skill |
|---|---|
| onboard a project right after `hx init`: survey an existing codebase, or found a new one from a description | run `hx onboard` (CLI; `--answers <file>` without a TTY); inside a run, `projeto-do-zero` |
| settle a new feature with the operator before any code or run (Claude Code only) | `hx-planning-by-design` |
| decide how a task runs, or write a task/assignment for another agent | `hx-choosing-flows` |
| write or edit a skill, a profile body, `AGENTS.md` or a prompt string | `hx-writing-prompts` |
| add or change an agent profile or a worker; write a custom workflow (`.ai/workflows/`) | `hx-creating-agents`; `hx-authoring-workflows` |
| see what a run or a child agent actually did | `hx-observing-runs` |
| integrate a finished run: PR, review, merge, archive the trace, remove the worktree | `hx-delivering-work` |
| recover a run that halted, failed or changed the wrong files | `hx-recovering-runs` |
| set up `.hx/config.toml`: gates, allowlist, `on_edit`, LSP, MCP, hooks, permissions | `hx-configuring-projects` |
| measure whether a change to a prompt, skill, profile or model helped | `hx-measuring-changes` |
| create or update a wiki page, spec or ADR | `wiki`, `adr` |

## Rules that hold everywhere

1. **The wiki is the authority.** ADRs decide, specs argue from them. A new decision goes into
   `docs/` (`hx wiki new <adr|spec|research|concept> "<title>"`), never only into a report.
   `docs/index.md`, `docs/log.md` and `docs/raw/` change only through `hx wiki`; pages are
   replaced (`Supersede:`), never deleted.
2. **Language.** Text a model reads and wiki pages are English, headings included. Text the
   operator reads (final reports, review notes) is Brazilian Portuguese. Code follows the
   surrounding code.
3. **One task shape.** Every task follows `docs/templates/TAREFA.md`: `Goal`, `Context`, `Scope`
   (`Change`/`Read`/`Keep`), `Criteria` (`| # | Criterion | How to verify |`), `Done when`, `Report`.
4. **Evidence over claims.** A criterion is met when a command ran green or a `file:line` shows
   it. A green gate or a child's report is a claim until you have seen that evidence.
5. **Done means the gates are green**: `[[validation.gates]]` (`hx check`; `bun run check` in hx).
6. **Memory has three homes** (ADR-0021): a project decision or knowledge goes to `docs/`; an
   operator's personal preference to your tool's own memory; session history and handoff to
   ai-memory, which is history, never instruction. On conflict: project instructions > wiki >
   task > ai-memory > tool result.
7. **Secrets stay out.** `.env` and the proxy's `config.yaml` are never read into a prompt or a
   commit; the proxy key comes from the environment variable the config names.

## Where things live

| Path | Holds |
|---|---|
| `.hx/config.toml` | models, gates, backend, budget, permissions (`strict` default, `auto`) |
| `.hx/workers.toml` | sandboxed worker policy (older repositories: `.ai/workers.toml`) |
| `.ai/agents/`, `.agents/` | project profiles (versioned) and local overrides (not versioned) |
| `.ai/skills/` | project skills |
| `.ai/CONTEXT.md` | domain glossary |
| `.ai/runs/<id>/` | one run: `events.jsonl`, `report.json`, `state.json` |
| `docs/` | the wiki: `adr/`, `spec/`, `concepts/`, `research/`, `raw/`, `templates/` |

Profiles and skills load in layers and the last layer wins by name: built-in defaults <
`.hx/lib/` (release pinned by `hx init`) < user (`~/.hx/lib/agents/`, `~/.hx/skills/`) <
`.ai/agents/`, `.ai/skills/` < `.agents/` (profiles only). `hx doctor` prints the resulting
`agentes:` and `skills:` lists; read them there instead of assuming a fixed set.
