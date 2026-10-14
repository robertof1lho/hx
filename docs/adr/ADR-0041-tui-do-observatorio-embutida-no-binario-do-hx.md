# ADR-0041: The observatório TUI embedded in the hx binary

- **Status:** proposed
- **Date:** 2026-10-09
- **Related:** ADR-0039 (observatório in the hx repository), ADR-0027 (self-sufficient binary), ADR-0026 (embedded floor)

## Context
Since ADR-0039, `hx observatorio` only worked from the checkout: it ran `bun run tui` in
`observatorio/`, which compiles the TUI (Go) and starts the API with `bun src/server.ts`. In the installed
binary (ADR-0027) there is neither `observatorio/` nor Bun, and the command only explained that you had to
clone the repository. The operator wants the observatório in the binary. The API is TypeScript without
dependencies and `bun build --compile` takes it along; the TUI is Go and needs its own executable
per operating system and architecture.

## Decision
The hx binary carries both halves of the observatório:

- **API:** `hx observatorio serve [observatorio.toml]` starts the observatório's API in the same
  process. The default config is `$HX_HOME/observatorio.toml`. The command puts the executable in `HX_EXE`,
  and the API uses that executable to pause, continue and delete runs when hx's source is not there.
- **TUI:** `scripts/build.mjs` compiles the TUI for each target's GOOS/GOARCH, without cgo and only with
  `vendor/`, and embeds it through `import … with { type: "file" }` (`src/_observatorio-tui.ts`, generated
  and deleted in the build). The first time, `hx observatorio` writes the TUI to
  `$HX_HOME/observatorio/<hash>/`, with an atomic write and one directory per version. Then it launches it
  with `HX_OBSERVATORIO_EXE`, and the Go launcher starts the API through `<hx> observatorio serve` instead of
  `bun src/server.ts`.
- From the checkout, nothing changes: `bun run tui` in `observatorio/`.
- `HX_BUILD_NO_TUI=1` compiles without the TUI. In that case, the binary's `hx observatorio` explains and
  exits with 2.

## Alternatives considered
| Alternative | Why not |
|---|---|
| Publish the TUI as a separate release artifact | It would be two downloads and two versions that can diverge; the binary would stop being self-sufficient (ADR-0027) |
| Rewrite the TUI in TS (ink, like `src/tui/`) | It is a large amount of work and duplicates a TUI that already works and has tests |
| Download the TUI on first run | Requires network and a place to publish, and removes the guarantee that the TUI is from the same commit |

## Consequences
- The binary grows about 8 MB per target, and the build and CI now need Go
  (`actions/setup-go` with the version from `observatorio/tui/go.mod`).
- The extracted TUI stays in `$HX_HOME/observatorio/<hash>/`. Old versions stay there, as with the
  embedded floor.
- Revisit if the TUI gains a cgo dependency, if the binary goes past a size limit that
  bothers distribution, or if the TUI is rewritten in TS.
