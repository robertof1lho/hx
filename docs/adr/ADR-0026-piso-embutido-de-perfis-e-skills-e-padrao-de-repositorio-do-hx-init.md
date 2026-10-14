# ADR-0026: Embedded floor of profiles and skills and the hx init repository standard

- **Status:** accepted
- **Date:** 2026-10-06
- **Related:** ADR-0016, ADR-0018, ADR-0019, ADR-0020, RESEARCH-0004

## Context

ADR-0018 made hx an executable that runs in any project, but the default profiles and skills
only existed if `hx init` downloaded the release package. The repository is private (anonymous
download gives 404), there is only one prerelease (GitHub's "latest" endpoint ignores it) and an old
`.hx/lib` does not bring new profiles (rc1 has no `reader`). In practice, a new project could end up
without `main` and without `manager`. Besides that, `hx init` did not prepare the repository for agents: no
instructions, no glossary, no wiki. The operator asked that the orchestration,
implementation, reading, research and review/test profiles and the implementation and project management
skills always exist, and that every initialized project have a repository standard with its own
LLM wiki (RESEARCH-0004).

## Decision

1. **Embedded floor.** The profiles (`manager`, `main`, `implementer`, `reader`, `researcher`,
   `reviewer`, `curator`) and the skills of `.ai/` are the lowest layer of every project
   (`src/config/builtin-floor.ts`). In the source code, the floor is the checkout's `.ai/`; in the binary,
   `scripts/build.mjs` embeds the files and they are written once to
   `$HX_HOME/builtin/<hash>/`. Order: embedded floor < `.hx/lib` (pinned release) <
   `~/.hx` < the project's `.ai/` < `.agents/`. The pinned release wins by name; the floor only fills in
   what is missing.
2. **The tester is the reviewer.** There is no `tester` profile: the `reviewer` runs the tests and judges
   each criterion.
3. **`AGENTS.md` at the root is the single source of instructions.** hx injects it, Claude Code reads it through
   the `@AGENTS.md` in `CLAUDE.md`, and Codex and other tools read it directly. `CLAUDE.md` only
   adds operator rules. hx keeps reading .ai/AGENTS.md, for compatibility.
4. **`hx init` sets up the repository standard** (`src/cli-commands/project-template.ts`), without
   overwriting anything: `AGENTS.md` with the detected commands, `CLAUDE.md`, `.ai/CONTEXT.md`,
   `.ai/agents/`, `.ai/skills/`, `experiments/`, the wiki (`hx wiki init`, now with the
   `TAREFA` template) and the entry page `docs/concepts/visao-geral-e-por-onde-comecar.md`.
5. **Optional release in init.** Without an explicit version, a download failure becomes a warning and init
   proceeds with the floor; a requested version that fails is still an error. `--offline` skips the download.
6. **Index with one line per page.** `docs/index.md` carries the summary of each ADR, spec and
   research page: the frontmatter `summary` or the first sentence of the section that decides the page.

## Alternatives considered
| Alternative | Why not |
|---|---|
| Require `hx init` with a download to have profiles | Private repo, prerelease and offline left the project without `main`; and an old `.hx/lib` missed new profiles |
| Embed the profiles as hand-written TypeScript strings | Would duplicate `.ai/agents` and `.ai/skills`; the build generates the module from the same source |
| Read the embedded profiles directly from memory, without writing to disk | Skills have attachments read by path (`skill_open(..., file=...)`, `read_file`); they need to be real files |
| Keep .ai/AGENTS.md as canonical | Tools outside hx do not find it, and Claude Code ignores `AGENTS.md` when there is a `CLAUDE.md` without an import |
| Create a `tester` profile | Would duplicate the `reviewer`, which already runs the tests and judges each criterion (operator decision) |

## Consequences

- Every project has the default team and the default skills, with or without a release, and a repository that
  any agent knows how to navigate starting from `AGENTS.md` and `hx wiki orient`.
- Changing a default profile or skill changes every project without `.hx/lib` on the next build: the floor
  is part of the product and goes into `bun run check` (test PP.5/PP.6).
- `$HX_HOME/builtin/` accumulates one folder per build hash; cleanup is manual for now.
- Trigger to revisit: if the floor grows past ~1 MB or if projects need to pin versions of
  individual skills, split the floor into a versioned package.
