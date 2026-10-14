---
title: Installing the local hx after a merge
type: concept
status: draft
updated: 2026-10-12
confidence: medium
summary: How the local binary `~/.local/bin/hx-exe` is rebuilt and swapped atomically after a merge into main (scripts/install-local.mjs and the post-merge hook).
sources: scripts/install-local.mjs, scripts/git-hooks/post-merge, scripts/git-hooks/install.sh
---

# Installing the local hx after a merge

`~/.local/bin/hx-exe` is the binary that the observatório shortcut (Super+Alt+O) and the
headless runs use on the operator's machine. It does not come from a release: it comes from the
checkout's build. On 2026-10-12 0.2.0 landed in main and `hx-exe` stayed at 0.1.0, because nothing
rebuilt it.

## The script

`bun run install:local` (= `bun scripts/install-local.mjs`):

1. compiles the machine's target by calling `scripts/build.mjs --target linux-<arch>` (the same
   build as the release: version from `package.json`, commit, floor and observatório TUI embedded);
2. copies `dist/hx-linux-<arch>` to a temporary file in the destination directory and requires it
   to answer `version`; if that fails, nothing is swapped and the script exits with an error;
3. copies the current binary to `<destino>.prev` (a single backup, overwritten on each install);
4. swaps by `rename` of the temporary file over the destination: the destination never disappears
   and processes already running stay on the old inode;
5. prints `old version → new version`.

Options: `--dest <caminho>` (default `$HX_INSTALL_DEST`, otherwise `~/.local/bin/hx-exe`),
`--skip-build` (uses the `dist/` that already exists) and `--from <binário>` (installs another
file; used by the tests). With `CI` set, or outside Linux x64/arm64, it exits 0 with a warning.

To go back to the previous version: `mv ~/.local/bin/hx-exe.prev ~/.local/bin/hx-exe`.

## The post-merge hook

`scripts/git-hooks/post-merge` runs the script in the background when the current branch is `main`
(a `--no-ff` merge from a worktree or a `git pull`). The output goes to
`~/.local/state/hx/install-local.log` (it honors `$XDG_STATE_HOME`); the hook always exits 0, even
without `bun` or with a broken build, so it never blocks or fails the merge. The build takes
a few minutes: check the log before opening the observatório right after a merge.

The hook is not active by default. Enable it once per clone with `sh scripts/git-hooks/install.sh`,
which runs `git config --local core.hooksPath scripts/git-hooks` and refuses to overwrite a
`core.hooksPath` already configured with another value. Since the clone's configuration applies
to its worktrees, feature worktrees also start using `scripts/git-hooks`; the hook only acts on
`main`.

## Contradictions
None recorded.
