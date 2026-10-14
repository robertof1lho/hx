# ADR-0039: The observatório lives in the hx repository; pausing, continuing and deleting runs

- **Status:** proposed
- **Date:** 2026-10-09
- **Related:** ADR-0025 (MCP as the control plane), ADR-0019 (wiki); SPEC-0013 Q48 (resources), Q51 (wall clock and idleness), Q56 (asynchronous control)

## Context
The observatório (TUI panel of the runs, VMs and CLIProxy) was a separate repository that read the disk
of hx's runs and the central registry `$HX_HOME/runs/index.jsonl`. It came into hx in
`observatorio/` through `git subtree`, with its history. With both in the same repository, the operator
wants to open the observatório from hx itself and act on a run from either of them: pause a
run that is spending for nothing and continue later, or delete a discarded run. hx only knew how to interrupt
(`hx_interrupt`, SIGINT); an interrupted run ends and only comes back through `hx resume`, in another run.

## Decision
The observatório is a part of the hx repository, with its own rules and gates, and hx gains
pausing, continuing and deleting runs in the core; the observatório only calls the hx CLI.

- **Place and gates.** `observatorio/` keeps its own `package.json`, `tsconfig.json`, tests and
  `AGENTS.md`. `bun run check` at the root runs `check:observatorio` (`bun test` and
  `bun run typecheck` in `observatorio/`). The TUI's `go test ./...` (`observatorio/tui/`) stays
  out of `check`, because it requires the Go toolchain; it runs with `bun run tui:test` inside
  `observatorio/`. Without `[hx] root`, the observatório's hx root is the parent folder of
  `observatorio/`, resolved from the module's location.
- **`hx observatorio`.** From the checkout, runs `bun run tui` in `observatorio/` (compiles the Go TUI,
  which starts the `bun src/server.ts` API and shuts it down on exit). In the compiled binary the folder does not
  exist: the command explains how to run it from the repository and exits with 2.
- **Pause (`hx pause <runId>`, MCP `hx_pause`).** Freezes the run's process and everything it
  launched. With its own scope (`hx-run-<pid>-*.scope`, Q48), it uses the cgroup v2 freezer
  (`systemctl --user freeze`; if systemd refuses, `cgroup.freeze`). Without its own scope (cgroup
  turned off, a child run sharing the parent's scope), SIGSTOP to the run's group, if it leads it, and to its
  process tree; someone else's group (terminal, parent run) never gets a signal. The run writes
  `process.json` (pid, `starttime` from `/proc`, scope) on the first event, so that whoever pauses from outside
  finds the process and does not signal a recycled pid; only governed runs (`hx run`, `resume`,
  `onboard`) write it, never the MCP server nor the TUI.
- **Events and state.** Whoever pauses writes `run_paused`/`run_continued` to `events.jsonl` (the frozen
  run does not write) and the state to `<runDir>/pause.json` (`paused`, `since`, method, target and the
  intervals already closed). The run's `EventLog` notices lines appended from outside and continues the
  numbering after them. `hx_status` shows `paused`; `hx_inspect` carries `paused` and `pausedS`; the
  report's `spend` gains `pausedS` when the run was paused.
- **Limits without the pause.** `hx continue` closes the interval in `pause.json` before unfreezing.
  The run reads that file (a pause clock with an mtime cache, `src/kernel/pause.ts`): the
  `Spend.elapsedSeconds` (basis for `maxWallSeconds` and for the deadline of each loop iteration) and the clock
  of the idle watchdog discount the paused time, and the deadline inherited by a child moves along with it.
- **LLM in flight.** A call that was in the air when the run froze may hit its timeout on
  continuing; the client retries once (before the response, as it already did on a connection failure; in the
  middle of streaming, now too).
- **Delete (`hx runs rm <runId> [--force]`, MCP `hx_delete_run`).** Removes only
  `<projeto>/.ai/runs/<id>/` (with the snapshot repository), checking that the path really is
  `.ai/runs/<id>` and not a symbolic link, and appends a `deleted` line to the central registry
  (append-only); `readRunIndex` and the observatório skip the deleted run. A running or paused run is
  refused; `--force` interrupts it first (continues if paused, SIGINT, second SIGINT, SIGKILL on the
  tree). The `hx runs rm` format follows the noun + subcommand pattern of `hx memory prune` and
  `hx wiki new`, and mirrors `hx_runs` in MCP.
- **Observatório.** The API gains `POST /api/projects/<p>/runs/<id>/pause`, `…/continue` and
  `DELETE /api/projects/<p>/runs/<id>[?force=1]`, which call the hx CLI from the configured root with
  explicit argv (never a shell) and return `{ ok, message }` (200, 409 on refusal). Since the API now
  changes state, it listens only on `127.0.0.1` and the actions require the `x-observatorio-acao: 1` header
  (a site open in the browser cannot send a simple POST to the local port). The TUI uses `p`
  (pause/continue) and `d` (delete, with a `y/N` confirmation, default no) in the run list and in the
  detail view; freezing the screen refresh moved to the space bar. A paused run appears with the
  `‖ pausado` badge and does not become `run_parado` nor `run_abandonado`.

## Alternatives considered
| Alternative | Why not |
|---|---|
| Keep the observatório in a separate repository | Two versions of the runs contract (events, index, pause.json) changing at different paces; hx would have no way to open the observatório. |
| Run `go test` in `bun run check` | Requires the Go toolchain on every machine and agent that runs hx's check; the TUI changes little and has `bun run tui:test`. |
| Pause only through SIGSTOP | Does not reach children that opened their own group (runners, commands with a timeout) without walking the tree; the cgroup freezer freezes the whole scope at once and is systemd's path. |
| The run discounting the pause by measuring clock jumps | Does not distinguish a pause from machine suspension nor from a slow step; `pause.json` is the single source and is the same one the status readers use. |
| Rewrite the central index to remove the deleted run | Breaks append-only (concurrent writes from other runs); a `deleted` line is enough. |
| The observatório importing hx's modules | Couples the two `tsconfig`/test setups; the CLI is the stable contract and already resolves the run's folder. |

## Consequences
The operator opens the observatório with `hx observatorio` and pauses, continues or deletes a run through the CLI,
through MCP or through the TUI, with the same rules. A change in the observatório breaks hx's `bun run check`.
A long pause may make the proxy close connections, and tool timeouts computed before the
pause (a command with an absolute deadline, an external runner) may expire right on continuing: they become an error
observation for the model, not the end of the run. On Windows there is no pause. Revisit if hx gains another
resource backend other than systemd, or if the observatório's TUI leaves the repository.

## Addendum (2026-10-09): removing projects from the observatório
The operator wants to remove from the observatório a project they no longer follow, at two levels: forget
(the runs stay on disk) or forget and delete the runs. The project's code is never touched.

- **`hx projects rm <raiz> [--runs] [--force]`, MCP `hx_forget_project`.** Takes a path, not a
  name (names collide); the noun follows `hx runs rm`. Forgetting appends
  `{"event":"project_forgotten","projectRoot":…,"at":…}` to the central registry and puts the root in
  `$HX_HOME/observatorio/ocultos.json`. `readRunIndex` and the observatório's discovery hide the
  project and what is inside it (worktrees in `.claude/worktrees/`); a newer `start` from
  inside it brings it back. Whoever only locates a run's folder (`hx runs rm`, a Claude
  Code session) still finds it (`includeForgotten`).
- **`--runs`.** Before forgetting, deletes each `.ai/runs/<id>` of the project and of its git worktrees
  (and those in the registry under the root) through `deleteRun`, with the same safeguards: only a real run folder,
  a live or paused run refused without `--force`. If there is a refusal, nothing is forgotten and the command exits with 1,
  saying how many runs it deleted and how many it refused.
- **Configured ones.** A project from `observatorio.toml` does not disappear through the registry (it does not depend on runs):
  the hidden list applies to it until `hx projects show <raiz>`, which also undoes the forgetting
  in the registry (`project_shown`). For a discovered one, the list applies until a newer run.
- **API and TUI.** `DELETE /api/projects/<nome>[?runs=1&force=1]`, `POST /api/projects/<nome>/show` and
  `GET /api/projects?hidden=1`; the actions require the same header and respond `{ ok, message }`
  (200, 409 on refusal, 400 on misuse). In the TUI's project list, `d` forgets, `D` forgets and deletes the
  runs (with live runs, a second confirmation before sending `force=1`) and `H` lists the hidden ones,
  where Enter shows it again. Every question defaults to no.

## Addendum (2026-10-09): cooperative pause for runs in a host process
`hx pause` only knew how to freeze the run's process, which requires a process that belongs only to the run. There are two
kinds of run that do not have that, and the investigation showed where each one lives:

- **`hx_start` (MCP) is detached.** The server launches `hx run --run-id <id>` as its own process
  (new session), governed like any `hx run`: it writes `process.json` itself (pid,
  `starttime`, systemd scope). Pausing, continuing and deleting already worked through the usual path;
  a test with a real process and the real Orchestrator (`test/mcp/governed-run.test.ts`) pins that.
- **MCP's synchronous `hx__<workflow>` and the interactive session (TUI) run inside the host
  process** (MCP server or `hx`), which also hosts other runs, the terminal and the transport.
  Freezing it would freeze all of that, so it is not frozen and no SIGINT is sent to its pid.

Decision: an Orchestrator without a resource guard (anything that is not `hx run`/`resume`/`onboard`) writes
`process.json` with `cooperative: true` (the host's pid) and wires a `PauseGate`
(`src/kernel/pause-gate.ts`) into `Spend`, the limit-accounting point that the loop already consults.

- **Pause.** `hx pause` writes `paused` with `method: "cooperative"` to `pause.json` (atomic
  rename) and returns right away. The agent loop calls `spend.checkpoint()` at the start of each
  iteration and before each tool; when paused, it writes `run_paused` and `run_pause_ack` (with the
  request's `since`) and waits without calling the model or spending budget. `hx continue` closes the
  interval; the run leaves the wait and writes `run_continued`. Whoever writes the events is the run itself
  (it is not frozen), never `hx pause`.
- **What does not stop.** A model call or a command already in flight finishes first; the pause takes effect at the
  next boundary. Work outside the agent loop (gates, setup, snapshot) also finishes.
- **State.** Until `run_pause_ack`, `hx_status` returns `state: running` with `pausing: true`
  ("pausando…"); afterwards, `paused`. The paused interval counts from the request, so the wall-clock
  and idleness limits (which already discount `pause.json`) exclude it entirely.
- **Stopping and deleting.** SIGINT to the pid of a cooperative run would kill the host, so
  `hx_interrupt` and `hx runs rm --force` write `interrupt.json`; the run sees it at the boundary (or within
  300 ms, through a watcher, during a long call), aborts through the Ctrl+C path
  (`halted_user`) and only then is the folder deleted. Without `--force`, a live cooperative run (running,
  pausing or paused) is refused like any other. In an interactive session the end is "no turn
  in progress" after `run_interrupted`.
- **End of the run.** The host remains alive after the end of a cooperative run; therefore, for it,
  the end event counts more than the live pid (`finished` and `alive: false`).

Revisit if a host starts running long work outside the agent loop (then the boundary
needs new checkpoints).
