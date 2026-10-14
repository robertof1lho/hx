# ADR-0038: Project environment ready before the first run: stack presets, dependency setup with network by the harness and an hx init commit

- **Status:** proposed
- **Date:** 2026-10-08
- **Related:** ADR-0028 (commands and network come from the project), ADR-0037 (guided onboarding), ADR-0009 (operations and jail), SPEC-0013 Q50 (network as a profile permission), SPEC-0014 R1 (commit without gates)

## Context

The operator ran `hx onboard` in an empty directory (`~/finance-plan`). The foundation wrote stack
ADRs (Python 3.12 with uv, FastAPI, pytest/ruff/mypy) and the skeleton ran as `hx run --agentic`,
which ended `halted_commit_failed` (run `20261008T225111-c087e1`). Four causes, all environmental,
none from the model:

1. **Allowlist.** Without `[tools].allow_commands`, the default only allows `git status/diff/add/commit`,
   `ls` and `cat` plus the gate commands; without gates, `python -m pytest`, `ruff` and `mypy`
   were `BLOCKED` and the implementer returned `NEEDS_CONTEXT`.
2. **No gates.** Onboarding only configured the gates after the skeleton existed (the
   candidates do not run before), and the agentic `commit` refuses without a gate (`allow_no_gates = false`).
   Chicken and egg: the skeleton could not commit because there was no gate, and there was no gate because
   there was no skeleton.
3. **No dependencies.** The agents run in ai-jail with `--no-network` (Q50); nobody installed
   `fastapi`, `pytest`, `ruff` or `mypy`.
4. **No commit.** The repository had no commit at all; the `git add -A` of the first agentic commit
   would take `.hx/`, `.ai/`, `docs/`, AGENTS.md and CLAUDE.md along with the skeleton.

## Decision

**1. Stack presets** (`src/config/stack-presets.ts`). Each known stack — `python-uv`,
`python-pip`, `node-npm`, `node-pnpm`, `bun`, `go`, `rust` — has an allowlist, gates, setup
commands, manifests that trigger the setup, `.gitignore` entries and the environment directory (`.venv`,
`node_modules`). The stack comes from the manifests (the lockfile decides the manager); without a manifest, or with
an ambiguous one (`package.json` without a lockfile), it comes from the text of the ADRs and then from AGENTS.md, as long as it is of the
same family. The caller can pass the stack explicitly.

| Stack | Gates | Setup | Manifests |
|---|---|---|---|
| `python-uv` | `uv run pytest -q`, `uv run ruff check .`, `uv run mypy src` | `uv sync --all-extras --all-groups` | `pyproject.toml`, `uv.lock` |
| `python-pip` | `.venv/bin/python -m pytest -q`, `… -m ruff check .`, `… -m mypy src` | `python3 -m venv .venv`, `.venv/bin/python -m pip install -e ".[dev]"` | `pyproject.toml`, `requirements*.txt` |
| `node-npm` | `npm run lint`, `npm test` | `npm install` | `package.json`, `package-lock.json` |
| `node-pnpm` | `pnpm run lint`, `pnpm test` | `pnpm install` | `package.json`, `pnpm-lock.yaml` |
| `bun` | `bun x tsc --noEmit`, `bun test` | `bun install` | `package.json`, `bun.lock(b)` |
| `go` | `go vet ./...`, `go test ./...` | `go mod download` | `go.mod`, `go.sum` |
| `rust` | `cargo clippy`, `cargo test` | `cargo fetch` | `Cargo.toml`, `Cargo.lock` |

**2. Dependency setup by the harness, with network** (`[setup]`, `src/validation/setup.ts`).
`[setup] stack = "…"` fills in `commands` and `manifests` from the preset; both can be declared by
hand; `timeout_s` defaults to 900. An unknown key fails closed. Rules:

- The harness is the one that runs it, never the model: the commands come from the config, not from a tool.
- It runs before the run's first round of gates and again whenever the hash of the manifests has changed
  since the last successful setup (in-memory state, one `EnvSetup` per run; the first call
  of each run always runs, because the environment may have been deleted). No manifest on disk yet
  (skeleton still to be made): it does not run. It also runs before the agent's `run_command`, by the same hash —
  a new `pyproject.toml` gets a `.venv` before the implementer's `uv run pytest`.
- Network: in the jail, the `JailOperations.withNetwork()` copy in orchestrator mode swaps
  `--no-network` for `--network` only in that process (ai-jail 1.21 has no middle ground; Q38's SOCKS
  allowlist does not serve package managers). Local, ssh and container use the machine's own
  network. Agents, gates and workers remain without network; a worker (with capabilities) never receives
  `withNetwork()`.
- Events `setup_start` (commands, how the network arrives, reason), `setup_done`, `setup_failed`.
- A failure becomes the failed `setup` gate (the others do not even run), with plain text: what failed,
  that the agents have no network, and that fixing the manifest makes the harness try again.

**3. Gates before the skeleton.** In a new project, right after the foundation, `hx onboard` calls
`applyStackPreset(cfg)` (`src/cli-commands/stack-setup.ts`): it writes the preset's gates,
`[tools].allow_commands` (what was there, or the default, plus the stack's allowlist and every gate
command) and `[setup]`, and completes `.gitignore`. Surgical editing of `.hx/config.toml` (adds
or replaces only the key touched, multi-line arrays included; only writes if the TOML remains valid)
and the in-memory `cfg` is updated along with it. The skeleton task now has gates that it itself makes
pass; the commit is no longer refused. An unrecognized stack: the old flow (gates after the
skeleton). In an existing project, gate detection that runs the commands continues; the preset
comes in only with allowlist and setup (`gates: false`).

**4. "hx init" commit at the start of the run** (`src/orchestrator/initial-commit.ts`). In a git
repository with no commits, before the work of the first run that commits (`implement`, `--agentic` and the
others; `spec` and `onboard` are left out), the harness commits on the host only `.hx/`, `.ai/` (without
`.ai/runs`), `docs/`, AGENTS.md, CLAUDE.md, `.gitignore` and `.mcp.json`, with `--no-verify`, without
hooks and with Q52's identity. The place is the start of the run, not onboarding: it also covers whoever does
`hx init` and goes straight to `hx run`, and in onboarding it takes the whole foundation (ADRs, AGENTS.md),
since the `onboard` runs do not commit. Event `hx_init_commit` (or `hx_init_commit_failed`).

**5. `hx doctor`** shows the detected stack, the setup commands and whether the environment is ready
(`.venv` or `node_modules` exists), with one action per problem.

## Alternatives considered

| Alternative | Why not |
|---|---|
| Let the agent install with network | Network in the agent's shell undoes Q50; an injected prompt would download whatever it wanted |
| Q38's SOCKS gateway with a registry allowlist | uv/npm/cargo do not speak SOCKS reliably; ai-jail 1.21 only has `--network` or `--no-network` |
| Setup on the host, outside the jail | The jail with `--network` works (measured: `uv sync` on 2026-10-08) and keeps secrets masked and the home private; the host is left only for the `local` backend |
| `allow_no_gates = true` until the skeleton exists | The skeleton would be delivered with nothing checked, exactly what SPEC-0014 R1 forbids |
| "hx init" commit in `hx onboard` | Does not cover `hx init` → `hx run`; and other ongoing work on onboarding called for minimal change there |
| Persist the setup hash in `.ai/` | A new file would go into the agentic commit's `git add -A`; the in-memory hash is enough (the setup is idempotent) |

## Consequences

- A new project with a known stack reaches the first run with allowlist, gates, dependencies and
  a clean commit. The price is time: the setup runs once per run (`uv sync` with no change takes
  seconds).
- The setup runs project code with network (the `pyproject.toml` build backend, `postinstall` scripts):
  the manifest may have been written by the model. Mitigation: the command is fixed, runs in the jail (secrets
  masked, private home) and only in that step. Trigger to revisit: an ai-jail with per-domain egress for
  package managers, or a malicious dependency incident.
- Deferred: setup in the best-of-N worktrees (`select: "best"`) and in workers with their own shell; presets
  for other stacks (poetry, yarn, Make); onboarding passing the explicit stack that the foundation
  chose instead of detecting it from the text.
