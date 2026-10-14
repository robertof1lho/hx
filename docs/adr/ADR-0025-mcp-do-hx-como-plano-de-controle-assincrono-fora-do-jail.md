# ADR-0025: hx's MCP as an asynchronous control plane outside the jail

- **Status:** accepted
- **Date:** 2026-10-05
- **Related:** ADR-0009, ADR-0012, SPEC-0004, SPEC-0011 (F37, superseded), SPEC-0013 (Q31, Q48, Q55, Q56)

## Context
Operator decision (2026-10-05): "quero seguir sua proposta de asynchronous control interface
para MCP do hx" ("I want to go with your asynchronous control interface proposal for hx's MCP"). Real use on the same day showed three defects of `hx mcp`:

1. **Synchronous:** each `hx__<workflow>` held the MCP request until the end of the run (10–40 min). The
   calling session was stuck and, since the stdio server is its child, the run died when the
   session restarted — and it restarted three times that day. That is why the observatório runs
   were launched by script (`setsid nohup bun src/cli.ts run --agentic …`), not through MCP.
2. **Narrow:** only the workflows; no `--agentic`, no choosing a project or worktree, no querying
   state or report, no interrupting.
3. **In the wrong jail:** SPEC-0011 (F37) put the whole server inside `ai-jail`. The project
   registration (`ai-jail -- hx mcp`) started without network, proxy key or `~/.bun` and dropped with
   `CONNECTION_CLOSED`; the user registration carried `--network --env … --map …` and `ai-jail`
   wrote those options into the repository's `.ai-jail` (dirty tree). And the runs launched from inside
   would end up in a nested jail.

## Decision
The MCP server is a **thin control plane that runs outside the jail** and never executes model
work in its own process. Tools: `hx_start` (launches `hx run --run-id <id>` **detached** —
`setsid`, its own session, stdio to `.ai/runs/<id>/process.log`, pid in `process.json` — and returns
the runId right away), `hx_status`, `hx_wait` (≤ 300 s, reads the disk, does not hold the run), `hx_report`,
`hx_runs` (project and git worktrees) and `hx_interrupt` (SIGINT → `halted_user`, idempotent). Everything
that is not `start` reads the run's disk, so another instance of the server sees the same state and
the run survives the session's death. F37's guarantee ("delegation does not execute without a sandbox") moves
to the right place: each run executes the tools through the project's backend (`jail` by default,
failing closed — Q31), with its own ceilings (Q48) and permission mode (Q55).

## Alternatives considered
| Alternative | Why not |
|---|---|
| Keep the server in the jail and only add tools | The detached run would inherit a jail without network/key, nested in the run's own; `ai-jail` would keep rewriting the repo's `.ai-jail` |
| Asynchronous MCP protocol tasks (task/notification) | The run would still be a child of the server and would die with the session; clients do not support them uniformly yet |
| Permanent HTTP server/daemon | One more piece to bring up and watch; stdio + on-disk state solves the case without a daemon |
| Execute the run in the server process and just not wait | Dies with the session — defect 1 again |

## Consequences
- Easier: any MCP client (Claude Code, another agent, the observatório) launches and follows
  long runs without a script and without holding the session; a session restart does not lose work.
- The synchronous `hx__<workflow>` tools remain, with the "Prefer hx_start" warning in the description (A60).
- Registration: `claude mcp add -s user hx -- bun --env-file=<hx>/.env <hx>/src/cli.ts mcp` (without
  `ai-jail` in front); the repo's `.mcp.json` does the same for whoever works on hx.
- Revisit if: the MCP protocol gains long-running tasks with broad client support, or if a run
  needs operator input midway (today it does not — ADR-0024).
