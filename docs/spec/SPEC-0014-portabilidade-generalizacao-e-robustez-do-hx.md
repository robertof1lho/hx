# SPEC-0014 — Portability, generalization and robustness of hx

- **Status:** implemented (2026-10-06, branch `worktree-perfis-padrao-skill-hx`): waves 1–5 in parallel fronts, merges `9e4b28b`…`bf527bd`; Windows executable verified in CI (job `windows`); the full suite on Windows stays with `continue-on-error` until the remaining failures reach zero
- **Date:** 2026-10-06
- **Depends on:** ADR-0009, ADR-0010, ADR-0016, ADR-0018, ADR-0023, ADR-0026, ADR-0027, ADR-0028
- **Sources:** RESEARCH-0004; read-only sweep of the code on 2026-10-06 (file:line below)

## 1. Problem

hx runs well in this repository, on this machine and with this operator's CLIProxy. Outside of that,
it fails in three ways.

**Portability (running on any Linux machine).**
- The release artifact is a JS bundle with `#!/usr/bin/env bun` (`scripts/build.mjs`, `Bun.build`
  with `target: "bun"`): it requires Bun installed. `bun build --compile` is not used. The
  `linux-arm64` artifact is the same JS generated on an x64 runner. CI uses `bun-version: latest`
  (`.github/workflows/build-portable.yml`), so the build is not reproducible. `INSTALL.md` does not
  say Bun is needed, and the Docker example starts from `node:22-alpine`.
- The npm wrapper builds the command as a string and runs it with `shell: true`
  (`npm-wrapper/bin/hx.js:65`): `hx run "adicionar X"` is split into words and a shell
  metacharacter in the task is executed (security flaw).
- The MCP `hx_start` relaunches `<HX_ROOT>/src/cli.ts` (`src/mcp/control.ts:85,101-113`), which does not
  exist in the installed binary.
- Private repo: `hx init`/`hx upgrade` only download with `GITHUB_TOKEN`, and the 404 shows up as
  "version not found" (`src/cli-commands/releases.ts:48,63-65`). `hx upgrade` only updates
  `.hx/`, not the binary, and rejects `-rc` tags (`src/cli-commands/upgrade.ts:46`).

**Generalization (any project, language and provider).**
- Bun/TypeScript is hardcoded in the defaults: `DEFAULT_ALLOW` (src/config.ts:18-28), the commands
  of the vanilla worker profiles (`src/workers/profiles.ts:97,131,148`), init's `WORKERS_TEMPLATE`
  (`src/cli-commands/init.ts`, `src/**`, `test/**`, `bun test`), the diagnostics hook that
  only knows biome (`src/hooks/diagnostics.ts:27-36`) and the text of the skills (`tdd`,
  `diagnostico-de-bugs`, `revisao-dois-eixos` say to run `bun test`). In a Python, Go
  or Rust project the worker cannot run `pytest`/`cargo test`: the capability is vanilla ∩ project, and the
  project can only restrict.
- **Zero gates passes silently:** `ValidationReport.passed` is `every(...)`, true on the empty
  list (`src/validation/gates.ts:79`). Without `[validation]`, `implement` approves, the agentic mode's
  `commit` commits without verifying anything (`src/tools/agentic.ts:119`) and `hx check` exits 0.
- Models tied to one proxy's catalog: `main = gpt-5.5` by default and profiles with
  `gpt-oss-120b-medium`, `claude-opus-5-5`, `gpt-5.6-terra` in the frontmatter. The preflight lists
  `/models` but does not check the configured models (`src/kernel/preflight.ts:20-40`): a
  different catalog only shows up as a failure after going through the whole fallback chain.
- Only the OpenAI dialect with `Authorization: Bearer` (`src/kernel/llm.ts:356-360`); Anthropic's native
  API and providers with `x-api-key` do not work; an empty key becomes `Bearer `.
- The vanilla profiles' `network: ["loopback:8317"]` is rejected by the parser
  (`src/operations/jail.ts:669`): through the intersection, no project can allow a host for
  a worker, and the Q38 allowlist becomes unreachable.

**Robustness (fail loudly, never halfway).**
- Workers require ai-jail even with the `local` backend (`src/workers/runner.ts:124`), and `jail = false`
  is rejected for a worker with `run_command` (`src/workers/config.ts:131`): without bubblewrap, the
  code-writer runs no test at all.
- The CLI has no top-level catch: an error in `loadConfig`/`Orchestrator.create` comes out as
  a Bun stack trace, without `report.json`; there is a `process.exit(2)` after creating the orchestrator
  (`src/cli.ts:671-697`); an invalid `--budget-usd` becomes `NaN`; a mistyped command opens the TUI
  with the error as the prompt (`src/cli.ts:724-727`).
- `hx doctor` does not check the Bun version, the existence of the models, an empty key, git identity,
  empty gates nor the workers' ai-jail requirement; an unreachable proxy does not change the exit
  code (`src/cli.ts:267,362-375,594`).
- `spawn_team` worktrees orphaned after SIGKILL are never cleaned up (there is no `worktree prune` in
  `src/`); the run lock has a race between two processes that see the same stale lock
  (`src/kernel/resources.ts:224-229`); `hx resume` restarts the phase without deduplicating effects.
- The `ssh` and `container` e2e tests only run with an environment variable, never in CI.

## 2. Decisions

- **D1 — Linux x64/arm64 and Windows x64 (ADR-0027, amends ADR-0023).** Portability is
  "any Linux x64/arm64 or Windows x64 with no prerequisite beyond the platform's sandbox".
  On Windows there is no ai-jail: `local` or `container` backend, Git for Windows shell or `cmd`.
  macOS stays out until a product decision (§5).
- **D2 — Self-sufficient binary.** The release starts publishing executables from
  `bun build --compile --target=bun-linux-{x64,arm64}` and `bun-windows-x64` (`hx-windows-x64.exe`), with the Bun version pinned in CI; the bundle
  with a shebang stops being the artifact. The embedded floor (ADR-0026) stays inside the binary.
- **D3 — No gate means no silent delivery.** Zero gates emits `gates_empty` (event and
  warning in the report), makes `hx doctor` exit with an error and makes `commit` refuse, unless
  `[validation] allow_no_gates = true` is declared in the project. `implement` keeps running, but the
  report flags the absence.
- **D4 — The project's stack defines the commands.** `hx init` detects the stack (`package.json` and the
  package manager from the lockfile, `pyproject.toml`, `go.mod`, `Cargo.toml`) and generates gates,
  `allow_commands` and worker paths. The vanilla profiles stop hardcoding commands: a worker's command
  ceiling becomes the project's gate commands plus its allowlist (the
  intersection rule of ADR-0016 stays; only the vanilla changes, becoming "the project decides"). The
  same holds for the vanilla `network` (`["*"]` = the project decides). Rule recorded in
  ADR-0028. The skills talk about "the
  gates' test command" instead of `bun test`.
- **D5 — Models checked before spending.** Preflight and `hx doctor` compare `[models]`, the
  `model:` of each profile and the fallback chains with the provider's `/models`; a missing model with no
  available substitute fails before the first call, with the hint to remap. `[models]` gains
  `profiles.<nome> = "<modelo>"` to remap default profiles without copying the file.
- **D6 — Provider by configuration.** `[llm] auth_header = "bearer" | "x-api-key"` and
  `extra_headers`; an empty key does not send the header. Document the verified providers
  (CLIProxy, OpenAI, OpenRouter, Ollama, vLLM). Anthropic's native API stays out (§4).
- **D7 — Without ai-jail, explicit and audited opt-in.** `[workers] unsandboxed_shell = true` allows
  workers with `run_command` without a jail; the report and `hx doctor` flag `unsandboxed_workers`. The
  default keeps failing closed.
- **D8 — Every exit writes the end.** A single wrapper in the CLI catches errors and signals and writes
  `run_end` with `failureClass` (and `report.json` when there is a run); numeric flags and commands are
  validated before any effect; an unknown command exits with an error and a suggestion.
- **D9 — Honest distribution.** npm wrapper with `spawnSync(binário, argv)` without a shell; `hx_start`
  relaunches `process.execPath` with `detached: true` (no `setsid` nor `src/cli.ts`);
  `releases.ts` accepts `GH_TOKEN` and gives the token hint on 404; `hx upgrade` accepts `-rc` and says
  how to update the binary (or updates itself); `INSTALL.md` reflects the compiled binary.
- **D10 — Cleanup at startup.** At the start of each run, `git worktree prune` and removal of the
  orphan `wt-*` in scratch; the run lock replaces "delete and recreate" with an atomic rename.

## 3. Acceptance criteria

Waves in execution order; each wave can be merged on its own.

**Wave 1 — fail loudly (S, no behavior change for those who already configured everything)**

| # | Criterion | How to verify |
|---|---|---|
| R1 | Zero gates emits `gates_empty`, the report lists the warning and `commit` refuses with `BLOCKED:` unless `allow_no_gates = true` | test in `test/tools/agentic.test.ts` "commit sem portões"; test in `test/validation/` for the event |
| R2 | `hx doctor` exits ≠ 0 with: empty gates, configured model missing from `/models`, empty LLM key, unreachable proxy, Bun below the minimum version | test in `test/cli/doctor*.test.ts` with a fake proxy; `hx doctor; echo $?` in a project without gates prints `1` |
| R3 | An error in `loadConfig`/`Orchestrator.create` exits with a one-line message and code ≠ 0, without a stack trace; with a run created, `run_end` has `failureClass` | test in `test/cli.test.ts` with an invalid TOML config |
| R4 | `--budget-usd abc` and an unknown command exit with an error before any effect | test in `test/cli.test.ts` |
| R5 | npm wrapper passes `hx run "a b; touch x"` on as a single argument and does not create `x` | test in `test/scripts/` executing `npm-wrapper/bin/hx.js` with a fake binary |

**Wave 2 — generalization**

| # | Criterion | How to verify |
|---|---|---|
| G1 | `hx init` in a Python (`pyproject.toml`), Go (`go.mod`) and Rust (`Cargo.toml`) project generates the stack's gates, `allow_commands` and paths | `test/cli-commands/init-template.test.ts` with one fixture per stack |
| G2 | A code-writer worker in a Python project runs `pytest` when it is a project gate command; it still does not run commands outside the gates and the allowlist | test in `test/workers/` |
| G3 | No hardcoded `bun` in `src/config/index.ts` `DEFAULT_ALLOW`, `src/workers/profiles.ts` nor in the default skills | `grep -rn "bun test" src/workers/profiles.ts .ai/skills` empty; skills PP test |
| G4 | Preflight fails before the first call when no model in a profile's chain exists in `/models`, with the hint to remap; `[models] profiles.reader = "x"` remaps the profile | test in `test/kernel/preflight.test.ts` with a fake proxy |
| G5 | `auth_header = "x-api-key"` sends `x-api-key`; an empty key sends no authentication header | test in `test/kernel/llm*.test.ts` with a fake server |
| G6 | A project can allow `example.com` for a worker (Q38 allowlist reachable) | test in `test/workers/capabilities*.test.ts` |

**Wave 3 — portability and distribution**

| # | Criterion | How to verify |
|---|---|---|
| P1 | The release publishes compiled executables `hx-linux-x64` and `hx-linux-arm64` that run `hx version` and `hx doctor` in an image without Bun | CI job that runs the binary on a clean `ubuntu:24.04`; `file hx-linux-x64` says ELF |
| P2 | The CI's Bun version is pinned | `.github/workflows/build-portable.yml` without `latest` |
| P3 | `hx_start` works from the installed binary | e2e test in `test/mcp/control.test.ts` using `process.execPath` |
| P4 | A private-repo 404 without a token says to export `GITHUB_TOKEN`/`GH_TOKEN`; `GH_TOKEN` is accepted | test in `test/cli-commands/releases.test.ts` (fake with `privateRepo`) |
| P5 | `hx upgrade v0.2.0-rc1` is accepted | test in `test/cli-commands/upgrade.test.ts` |
| P6 | `INSTALL.md` describes the compiled binary, with no Bun prerequisite | inspection of `INSTALL.md` |

**Wave 4 — execution robustness**

| # | Criterion | How to verify |
|---|---|---|
| R6 | `unsandboxed_shell = true` lets the worker with `run_command` run without ai-jail; report and doctor flag `unsandboxed_workers`; without the key, it keeps failing closed | test in `test/workers/` |
| R7 | An orphan `wt-*` worktree from a dead run is removed at the start of the next run | test in `test/operations/worktree*.test.ts` |
| R8 | Two processes competing for a stale lock: only one wins, and neither deletes the other's new lock | test in `test/kernel/resources*.test.ts` |
| R9 | The `ssh` and `container` e2e run in CI (Docker service in the job) | `.github/workflows/` with the job; `gh run view` green |

**Wave 5 — Windows (ADR-0027)**

| # | Criterion | How to verify |
|---|---|---|
| W1 | The release and CI produce a compiled `hx-windows-x64.exe`, without requiring Bun | CI `windows-latest` job downloads the artifact and runs `hx-windows-x64.exe version` |
| W2 | On a clean `windows-latest`, `hx doctor`, `hx init`, `hx wiki orient`, `hx wiki index`, `hx wiki lint` and `hx check` exit 0 in a freshly initialized project | CI `windows-smoke` job green |
| W3 | `hx init` on Windows writes `backend = "local"` and the opt-in for workers without a jail, with a comment | test in `test/cli-commands/init*.test.ts` with a simulated platform; `windows-smoke` job checks the file |
| W4 | `run_command` and gates on Windows use Git for Windows' `bash` when present and `cmd.exe` without it; `<run_context>` and `hx doctor` say which | unit test with a simulated `Bun.which`; `windows-smoke` job runs an `echo ok` gate |
| W5 | File tools accept `\` and `/`, refuse to escape the root also with a path on another drive letter or with different case, and return paths with `/` | test in `test/tools/fs*.test.ts` with Windows paths (`path.win32`) |
| W6 | The test suite runs on `windows-latest` (POSIX-only tests marked and justified) | CI `bun test` job on Windows green |

## 4. Out of scope

- **macOS:** ADR-0023 holds for it; the trigger is a real operator needing it.
- **Native Windows sandbox:** out (ADR-0027); isolation on Windows is via `container`.
- **Anthropic's native API (Messages):** CLIProxy and OpenRouter already expose Claude in the OpenAI
  dialect; the trigger is a user without access to either of them.
- **Effect deduplication in `hx resume`** (L): requires a marker per tool call; the
  trigger is a real case of a duplicated effect after a resume.
- **Splitting `orchestrator/machine.ts`:** high-risk refactoring, with no behavior change;
  left for after wave 2, which touches the same boundaries.
- **Publishing to npm:** still depends on `NPM_TOKEN` (release concept).

## 5. Risks and open questions

**Parallel execution (operator's decision, 2026-10-06).** The waves run at the same time, one
front per worktree from the same commit, with an owner per file to avoid conflicts; the
controller merges in the order A → B1 → B2 → D → C1 → C2 and runs `bun run check` after each
merge. Fronts: **A** wave 1 without the doctor (empty gates, CLI, flags); **B1** G1–G3, G6
(stack, workers, skills); **B2** G4, G5 and R2 (models, provider, doctor); **C1** P1–P6, R5 and W1
(build, CI, release, npm wrapper, INSTALL); **C2** W3–W6 and P3 (Windows code, MCP); **D** R6–R9.


- **Private repo** (product owner): making the repository, or only the releases, public solves
  `hx init` without a token on any machine; keeping it private requires a token on every machine (P4 only improves
  the message).
- **D4 changes the rule of the vanilla profiles:** the command ceiling comes from the project. The defense
  remains the jail without network and the `auto` mode floor; an ADR amending ADR-0016 is warranted before
  wave 2.
- **D7 is a security opt-out:** the default stays closed, but a project can turn off the workers'
  jail. The flag in the report and in the doctor is the mitigation.
- **`bun build --compile`** produces ~90 MB binaries and may have behavior differences with
  `import.meta.dir` (already handled in the embedded floor) and with the TUI (ink); wave 3 starts with a
  smoke test of the compiled binary.
