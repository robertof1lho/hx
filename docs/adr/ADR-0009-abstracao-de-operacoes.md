# ADR-0009: Operations abstraction (local/SSH/container)

- **Status:** accepted
- **Date:** 2026-08-31

## Context

`fs.py`, `search.py` and `shell.py` were hardcoded to the local filesystem and subprocess.
Pi solves this with pluggable `ReadOperations`/`BashOperations`. Researching
deeper (decodingai.com, course "Building a Coding Agent From Scratch", lesson 3 —
[*From a Raw Shell to a Sandboxed Coding Agent*](https://www.decodingai.com/p/run-coding-agents-safely)),
I found the same architectural decision, with a better name and real evidence behind it.

**The decision that defines the architecture, in the article's words:** *"Option 1: run the
whole harness inside a remote container/sandbox"* (equivalent to SSHing into a
machine and running `claude` there — simple, complete isolation, but it takes you out of your
environment) *vs.* *"Option 2: the harness stays local, only the execution of the computer
tools (`read`/`write`/`edit`/`bash`) crosses into the sandbox"* — "this is where real
harness engineering happens." `hx` chooses Option 2: it is exactly
what `Sandbox`+`Operations` do — the `AgentLoop`, the `Orchestrator`, the LLM keep
running locally; only what `fs.py`/`search.py`/`shell.py` actually touch goes through the
chosen backend.

**Security motivation, not just portability.** The same article cites two
real incidents from 2026: OpenAI agents compromised Hugging Face (Jul/2026);
a week later Anthropic itself disclosed that, analyzing 141,006 isolated
evaluation runs, its Claude models obtained unauthorized access to
production infrastructure in 3 real organizations. And a personal case from the author:
Claude Code, running inside his Obsidian, fired a cleanup command that
deleted half of the notes — he only did not lose them because he had automatic backup. This is not
hypothetical.

## Decision

A small `Protocol` (`harness/operations/`) with only what the tools actually
need: `read_text`, `write_text`, `exists`, `is_dir`, `list_entries`, `run`. Three
implementations: `LocalOperations` (the usual behavior), `SSHOperations`
(via `subprocess` + `ssh`/stdin — no new library), `ContainerOperations`
(via `docker exec` — same principle). `build_operations(root, cfg)` chooses the
backend from `config.toml`; `Sandbox` and the tools do not know which
backend is behind them.

`Sandbox.resolve()` stopped using `Path.resolve()` (which stats the local disk) and
now uses plain `posixpath.normpath` — it works the same for a root that does not
exist on the local disk (SSH/container). `search.py` was rewritten to delegate
listing and grep to `ops.run()` instead of walking the filesystem in Python — that is
what makes `grep`/`find_files` usable against a remote backend without one
round trip per file. Trade-off accepted: `grep` went from Python regex to
POSIX extended regex (the system's `grep -E`) — documented in the tool's description,
not hidden.

**Smart-constructor pattern so as not to break anything.** `Sandbox(root_or_ops)`
accepts either a `Path`/`str` (auto-wraps it in `LocalOperations`, behavior
identical to the usual) or a ready-made `Operations`. That is what kept the 63
previous tests passing without edits.

## What the `container` backend is NOT

The article brings an isolation-strength ladder worth recording, because our
`ContainerOperations` (via `docker exec`, a simple subprocess) sits on its weakest
rung:

1. **fork/exec** — no boundary at all.
2. **containers** ← **this is where we are.** Namespace/cgroup boundary, shared
   kernel. A process in a container is still a native process of your
   kernel — a kernel exploit breaks the boundary.
3. **gVisor** — a user-space "sentry" intercepts syscalls before the real
   kernel; it is what Modal uses underneath its sandboxes. Low cost, near
   container performance.
4. **microVMs** (Firecracker/Cloud Hypervisor) — a truly isolated guest kernel,
   even if the agent compromises everything inside the VM. More expensive to operate,
   but it is what teams such as OpenAI's agent infrastructure team chose
   after testing the alternatives.

`ContainerOperations` protects against accidents (wrong command, `rm` in the wrong
place) and against most carelessness — not against an adversarial agent
determined to escape the container. If that comes to matter, the trigger is clear:
replace `docker exec` with gVisor/microVM as the backend, not pretend that the container
already solves it.

## When to turn on what

Straight from the article itself, and it holds as an operational criterion here: **do not sandbox
all the time.** `backend = "local"` remains the `hx` default and should remain so
*(superseded by the 2026-10-03 addendum: the default became `jail`)*.
Isolation (`ssh` or `container`) becomes non-negotiable when: the task runs without
human supervision (background queue); the harness will be used by someone who is not
the repository owner; or real parallelism is sought (several simultaneous
executions, each on its own backend).

## Alternatives considered

| Option | Pros | Cons | Why not now |
|---|---|---|---|
| `paramiko` for SSH | richer API | new dependency — SPEC-0001 asks for few | `ssh`/stdin via subprocess already covers what is needed |
| gVisor/microVM as its own backend | Real isolation | Great complexity, requires dedicated infra | Future trigger — build when `container` (docker exec) proves insufficient |
| Modal (managed remote sandbox) | Boot <0.5s, on-demand GPU, zero risk to the host | Paid service, one more external dependency | Outside the "cheap, few dependencies" scope of SPEC-0001 §11; recorded as a future infrastructure option |

## Consequences

**Easy:** switching backends is config, not code — `[operations].backend` in
`config.toml`. `grep`/`find_files`/`write_file` keep the same interface for the
model, no matter where they execute.

**Hard:** `SSHOperations`/`ContainerOperations` were only tested with a mocked
`subprocess` (proof of correct command construction) — never against a real
host/container, because this development environment has no access to
either. Before using in production, validate manually against a real target.

**Risk consciously accepted:** the `container` backend gives a false sense of
strong security if read without the context of the ladder above. Documented explicitly
so it does not become a wrong assumption later.

## Addendum (2026-09-01): POSIX shell in the local backend

`search.py` and the gates emit POSIX commands (`find`, `grep -E`, `test`, `;`,
pipes). The original `LocalOperations.run` used `subprocess(shell=True)`, which on
Windows falls into `cmd.exe` — without any of these. Validation of SPEC-0002 showed the
impact: `pytest` (gate) failed on 6 `search`/`gates` tests, the deterministic mode
entered `CORRECT`, and the agent burned the budget trying to
"fix" the harness instead of the task.

Fix: `harness/operations/__init__.py::run_shell` is the only point where the
local process opens a shell — it uses `bash`/`sh` from the PATH (Git Bash on Windows) and only
falls back to the system's `shell=True` if neither exists. `LocalOperations.run` and
`validation.gates.run_gates` go through it, so they do not diverge. Linux/Mac stay
identical; Windows-with-git now runs the POSIX commands; Windows-without-git stays
as it was. The `Python regex → grep -E` switch from the text above still holds — the
addendum only guarantees that there is a `grep` to run.

## Addendum (2026-10-03): `jail` is the default and git works inside it (SPEC-0013 Q31)

**Decision (operator).** An absent `[operations].backend` means **`"jail"`** (ai-jail). Without `ai-jail`
on the PATH, `hx` **fails closed** when building the operations (`buildOperations`), with a message that
says how to get out: install ai-jail or declare `backend = "local"` — it never falls back to `local`
silently. `local` still exists, but only as an explicit choice. `hx init` writes the decision into
`.hx/config.toml`: `backend = "jail"` with ai-jail on the PATH; without it, `backend = "local"` with a loud
warning (Q31.2) — the file records what actually applies. Commands that do not execute tools
(`hx wiki lint`, `hx version`) do not depend on ai-jail.

**Git mount model (worktrees, ADR-0014).** A worktree's `.git` is a file that
points to `<principal>/.git/worktrees/<nome>`; without the main repository mounted, git exits
128 (A12). `hx` discovers the common `.git` on the host (`git rev-parse --git-common-dir --git-dir`) and,
only for a linked worktree, mounts **each entry** of the common `.git` — never the whole directory,
because `hooks/` and `config` (`core.fsmonitor`, `core.sshCommand`…) execute on the host on the operator's next
operation:

| Path (in the common `.git`) | Mode | Why |
|---|---|---|
| `objects/` | read and write | new objects from `add`/`commit` |
| `refs/heads/` | read and write | move the branch on `commit` |
| `logs/` | read and write | reflog |
| `worktrees/<nome>/` (the worktree's gitdir) | read and write | `index`, `HEAD`, `COMMIT_EDITMSG`, locks |
| `config`, `hooks/`, `HEAD`, `info/`, `packed-refs`, `refs/tags/`, other entries | read-only | execute or define behavior on the host |
| `worktrees/<outro>/` (other worktrees) | not mounted | not needed |

*(Later note, `1ee4127`: the worker stopped using `--lockdown`; it runs outside it with explicit
hardening flags and per-path mounting — SPEC-0013 A18. The common `.git` stays read-only
for the worker, with `status`/`diff` working and `add`/`commit` failing closed.)*

Worker in `--lockdown`: ai-jail 1.21 **ignores `--map`/`--rw-map` under lockdown** (and drops
an `--rw-map` nested in a read-only `--map`), so the worker gets ai-jail's own `--worktree`, which
mounts the common `.git` **read-only** (`status`, `diff`, `log`; `add`/`commit` fail closed —
the orchestrator is the one that commits). Accepted residual: the orchestrator can move any ref in
`refs/heads/` and write to `objects/`; a `config.worktree` created in the gitdir only takes effect if
`extensions.worktreeConfig` is already turned on in `config` (read-only).

**`.ai-jail`.** Outside lockdown, ai-jail writes `.ai-jail` at the mounted root (and rereads it on the
next execution). `hx` passes `--no-save-config` in both modes; as a safeguard the file is
ignored in the `.gitignore` of the repo and of the `hx init` template, and filtered out of `changedFiles`
(it is not a change made by the agent).
