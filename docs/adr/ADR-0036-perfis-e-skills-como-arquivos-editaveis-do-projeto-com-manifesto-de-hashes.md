# ADR-0036: Profiles and skills as editable project files, with a hash manifest

- **Status:** accepted
- **Date:** 2026-10-08
- **Related:** ADR-0018 (portable executable, `hx upgrade`), ADR-0026 (embedded floor and the `hx init` repository standard), ADR-0033 (how skills reach the agents)

## Context

With ADR-0026, every project resolves the default profiles and skills through the floor embedded in the binary
(written to `$HX_HOME/builtin/<hash>/`) or through the release pinned in `.hx/lib`. `hx doctor`
listed the 16 profiles and the 24 skills, but the project created by `hx init --offline` had
none of them in `.ai/agents/` nor in `.ai/skills/`: only two `.gitkeep`. The operator had nothing
to read, edit or version, and an edit made in `$HX_HOME/builtin/` vanished on the next build.
Copying the files into the project solves that, but creates another problem: a naive `hx upgrade`
would delete the edits, and one that never touches the files would leave the project stuck at the
version from the day of the init.

## Decision

1. **Init copies the files.** `hx init` (with or without `--offline`) writes to `.ai/agents/` and
   `.ai/skills/` the effective set of profiles and skills: the embedded floor overlaid by the release
   in `.hx/lib`, with the same rule as resolution (profile per file, skill per whole folder,
   with `references/` and attachments). An existing file is never overwritten. The output says how many
   profiles and skills were written.
2. **Hash manifest.** `.hx-manifest.json` in `.ai/` (versioned) keeps, per path relative to
   `.ai/`, the SHA-256 of the content hx wrote, plus `source` (the release tag or
   `piso embutido`) and `format: 1`. A file with the manifest's hash is untouched; a different
   hash is a user edit. A file that already existed before the init and differs from hx stays out of
   the manifest: it belongs to the project. `.hx.lock` remains just the release tag.
3. **Upgrade respects edits.** `hx upgrade <versão>` (after installing the release) and
   `hx upgrade` without a version (only this hx's floor plus the already pinned release) update the untouched
   files and add the new ones. An edited one stays as it is; if hx changed the file since
   delivering it, the new version goes to
   `<arquivo>.hx-new`, with a list in pt-BR for the manual merge; the old hash stays in the
   manifest, so it remains edited on the next upgrade. A file delivered and deleted by the
   user stays deleted and is listed. A file identical to the new version only has its hash
   updated (covers the manual merge).
4. **`--force` overwrites everything.** In `hx upgrade`, `--force` lists the edited and deleted files that
   will be overwritten and then writes hx's version to all of them. The same `--force` still
   confirms a major version change.
5. **Resolution unchanged.** The project's `.ai/` wins over the floor, as in ADR-0026; the floor remains
   as a fallback (for example, `hx doctor` outside a project or a deleted profile).
6. **Doctor shows the origin.** `hx doctor` groups profiles and skills by origin (`projeto`,
   `global`, `release`, `piso`), and `--json` carries `origens.agentes` and `origens.skills`.

## Alternatives considered
| Alternative | Why not |
|---|---|
| Keep only the embedded floor | The project has nothing to read or edit; an edit in `$HX_HOME/builtin/` is lost on the next build |
| An upgrade that overwrites `.ai/` | Deletes the user's edits without warning |
| An upgrade that never touches `.ai/` | The project stays stuck at the init's version; new hx profiles and skills do not arrive |
| Hashes in `.hx.lock` | `.hx.lock` is read as a tag (`hx version`, `hx upgrade`); mixing the formats breaks whoever reads it |
| Automatic three-way merge | Requires keeping the base of each file and resolving conflicts in a prompt; `.hx-new` with a manual merge is predictable and sufficient for prompt files |
| A new flag (`--overwrite`) instead of reusing `--force` | The operator decided on `--force`; `hx upgrade` already lists what it overwrites before writing |

## Consequences

- The project now versions the profiles and skills it uses, and a local edit wins over the default without
  depending on `.agents/`.
- `hx upgrade` is the only path that updates `.ai/`; whoever uses only the new binary, without running
  `hx upgrade`, keeps the init's files (the floor only fills in missing names).
- `*.hx-new` files show up in `git status` until the user merges and deletes them. They do not
  enter resolution: profiles are `*.md` and skills are `SKILL.md`.
- `--force` does two things (major version and overwriting `.ai/`). Trigger to revisit: if
  someone loses edits when confirming a major, split the flags.
