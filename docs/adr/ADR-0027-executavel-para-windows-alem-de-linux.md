# ADR-0027: Executable for Windows in addition to Linux

- **Status:** accepted
- **Date:** 2026-10-06
- **Related:** ADR-0023 (amended), ADR-0009, ADR-0018, ADR-0026, SPEC-0014
- **Amendment:** ADR-0023

## Context

ADR-0023 restricted hx to Ubuntu. On 2026-10-06 the operator decided: "o projeto também
precisa ter executável válido para Windows" ("the project also needs a valid executable for Windows"). The default sandbox (ai-jail, bubblewrap) only exists on
Linux, and resource governance uses cgroup/systemd and `/proc`. `LocalOperations` already runs commands
through Git for Windows' `bash` when it is on the PATH and falls back to `cmd /c` without it
(`src/operations/local.ts:122`). macOS remains out: the request was Windows.

## Decision

1. **Platforms:** Linux x64/arm64 (primary, ADR-0023) and **Windows x64**. The release publishes
   `hx-windows-x64.exe`, compiled with `bun build --compile --target=bun-windows-x64`, without
   requiring Bun on the machine.
2. **"Valid executable" on Windows** means that, on a clean `windows-latest`, these work:
   `hx version`, `hx doctor`, `hx init` (with the repository standard), `hx wiki
   orient|index|lint`, `hx check`, and `hx run` with the `local` or `container` backend (Docker
   Desktop). CI verifies this on every push.
3. **Sandbox:** without ai-jail on Windows, the `jail` backend keeps failing closed with a
   message telling you to declare `local` or `container`. `hx init` on Windows writes `backend =
   "local"` and the opt-in for workers without a jail (SPEC-0014 D7) explicitly, with a comment,
   as it already does on Linux when ai-jail is missing. The report marks `unsandboxed_run`.
4. **Shell:** agent commands and gates run through Git for Windows' `bash` when
   present; without it, through `cmd.exe`. `<run_context>` and `hx doctor` say which shell applies, and
   doctor recommends Git for Windows.
5. **Paths:** hx accepts `\` and `/`, compares paths case-insensitively on
   Windows and returns paths with `/` in tool outputs.
6. **Resources:** without cgroup/systemd/`/proc`, resource governance degrades to the already existing per-process
   ceiling; the one-run-per-machine lock remains.

## Alternatives considered
| Alternative | Why not |
|---|---|
| Require WSL and treat Windows as Linux | It is not a Windows executable; the operator asked for a valid `.exe` |
| Native Windows sandbox (AppContainer, Windows Sandbox) | High cost and no path in Bun; `container` via Docker Desktop covers whoever needs isolation |
| PowerShell as the default shell | The gates and prompts are written in POSIX syntax; Git Bash covers the common case and `cmd` stays as a fallback |

## Consequences

- CI gains a `windows-latest` leg (runner cost) and the code needs to avoid
  POSIX assumptions (`setsid`, `/proc`, `cp -a`, the `/` separator).
- Runs on Windows are unsandboxed by default; the defense is the explicit opt-in, the mark in the report
  and the `strict` permissions mode.
- Trigger to revisit: a real request for macOS, or for a native sandbox on Windows.
