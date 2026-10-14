# ADR-0028: The workers' command and network ceiling comes from the project

- **Status:** accepted
- **Date:** 2026-10-06
- **Related:** ADR-0016 (amended), SPEC-0011, SPEC-0014
- **Amendment:** ADR-0016

## Context

In ADR-0016 a worker's capability is vanilla profile ∩ project policy ∩ grant, and the
project only restricts. The vanilla profiles hardcode Bun commands (`bun test`, `bun run tsc --noEmit`,
`bun run lint`, `src/workers/profiles.ts:97,131,148`) and `network: ["loopback:8317"]`, which the
parser refuses (`src/operations/jail.ts:669`). Result: in a Python, Go or Rust project the
code-writer does not run the tests, and no project can free a host for a worker
(SPEC-0014 §1).

## Decision

1. The vanilla profiles stop hardcoding commands and network. A worker's command ceiling is the
   union of the project's gate commands (`[[validation.gates]]`) with the `allow_commands`
   declared in its policy; the network ceiling is what the policy declares.
2. What remains from ADR-0016: tools, read and write paths and skills remain an
   intersection with the vanilla; per-task grants only restrict; the jail without network and the floor of the
   `auto` mode (ADR-0024) still apply on top.
3. `hx init` generates the gates and the `allow_commands` from the detected stack.

## Alternatives considered
| Alternative | Why not |
|---|---|
| Vanilla profiles per language (python-writer, go-writer…) | Multiplies profiles and still does not cover stacks outside the list |
| Keep the vanilla fixed and let the project widen freely | Loses the ceiling: any command would come in through the policy |

## Consequences

- The ceiling becomes auditable in a single place: the project's `config.toml` and `workers.toml`, which
  are versioned and reviewed.
- A badly written gate widens what the worker can run; the defense is reviewing the policy and the
  jail.
