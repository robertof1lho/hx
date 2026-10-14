# ADR-0023: Ubuntu-only support

- **Status:** accepted; amended by ADR-0027 (Windows x64 is also a supported platform)
- **Date:** 2026-10-05
- **Related:** ADR-0018, ADR-0014

## Context
Operator decision on 2026-10-05: "remove macOS support; I only want Ubuntu support".
ADR-0018 planned binaries for Linux and macOS (x64 and arm64) and a Homebrew tap. In practice
macOS cost without return: CI ran a `macos-latest` leg only to catch failures of the
platform that produced the darwin binaries (`preload.test.ts` broke there in 8 consecutive
merges; the load of the macOS runner motivated A24 of SPEC-0013), and `publish-homebrew`
required PR permission for the `GITHUB_TOKEN` and a formula maintained in the repository. The
operator and the target VM run Linux.

## Decision
hx supports only Linux, verified on Ubuntu 24.04. From that it follows:

- CI (`ci.yml`) runs a single job, on `ubuntu-24.04`, with no OS matrix.
- The build matrix (`scripts/ci-build-matrix.mjs`) and the release produce only `hx-linux-x64`
  and `hx-linux-arm64`; the manifest does not list darwin binaries.
- Publishing on Homebrew goes away: the `publish-homebrew` job, the
  `.homebrew-checksums-<versão>` file, `formula/hx.rb` and the tap instructions. What stays is npm
  (`npm-wrapper`, now `os: ["linux"]`) and direct download from the GitHub Release.
- Runtime code with a macOS branch that only degrades gracefully (copying
  `node_modules` with `cp -cR`, resource admission without `/proc`/cgroup, reading the
  command line via `ps` in the test preload) **stays**: it is cheap, it also covers Linux without `/proc`
  or without systemd, and removing it simplifies nothing. The branch that only chose a darwin asset
  that no longer exists (`platformBinary` in `src/cli-commands/releases.ts`) goes away.

## Alternatives considered
| Alternative | Why not |
|---|---|
| Keep macOS in the build, without CI | A binary published without testing; history shows it breaks without anyone seeing |
| Keep Homebrew only for Linux | Tap and formula for an audience that already has npm and direct download; permission and maintenance cost without demand |
| Delete all `darwin` branches from the runtime | Several also serve Linux without `/proc`/systemd; zero gain and regression risk |

## Consequences
- There are no darwin binaries nor a Homebrew formula; macOS users have no supported path.
- The macOS code paths that remained are **unsupported and untested** on a
  real macOS (only through argv or simulation on Linux).
- CI becomes faster and cheaper (one leg) and the release has one fewer publishing job
  to fail.
- Amends ADR-0018 in the platform targets and in Homebrew; the rest of it holds.
- Trigger to revisit: an operator or real user needing to run hx outside Linux.
