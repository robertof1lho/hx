# SPEC-0011 — Phase 7: declarative workers and safe delegation

- **Status:** implemented (2026-10-01) — criteria F28–F37 covered in `test/workers/acceptance.test.ts` and neighboring tests
- **Date:** 2026-09-12
- **Depends on:** SPEC-0010 Phases 6a–6d; ADR-0007, ADR-0009, ADR-0011, ADR-0016
- **Planned implementation:** strict TypeScript, zero runtime dependencies in the core

## 1. Problem

The Orchestrator already creates agents by profile, but profile, process capability and project
policy are not the same contract. A prompt asking a worker to "only read" does not
prevent it from receiving write tools; a task "implement X" does not declare
which directories, commands or connections are needed. To delegate via `hx mcp`
under `ai-jail`, `hx` needs to compute and apply minimal capabilities before starting
a worker.

The project also needs to see and edit the policy without duplicating the profiles maintained
by the product.

## 2. Goal and non-goals

### Goal

Deliver workers with vanilla profiles, per-project declared restrictions and ephemeral
per-task grants. The Orchestrator mediates context/capability requests and every relevant
action appears in the run's `EventLog`.

### Non-goals

- Do not create a new model runtime, MCP protocol or distributed scheduler.
- Do not allow a worker to elevate its own capabilities.
- Do not implement replay after a crash, resumption, a navigable session tree or a durable
message queue.
- Do not implement bidirectional streaming of `claude -p`, Control Center or reading from
Langfuse. These items require a queryable source of sessions and are a later phase.
- Do not expose the open internet, credentials or the real `$HOME` by default.

## 3. Ubiquitous language

| Term | Meaning |
|---|---|
| **Vanilla profile** | Profile shipped with `hx`; defines the immutable capability ceiling of a role. |
| **Project policy** | Configuration `.hx/workers.toml` (or, in older projects, the `workers.toml` in `.ai/`) that enables a profile and only restricts it. |
| **Grant** | Ephemeral scope provided by the Orchestrator when creating a worker instance; it only restricts or specializes fields declared delegable. |
| **Effective capability** | Intersection of vanilla, project and grant. It is the only input for tools, environment and sandbox. |
| **Worker** | Agent instance for one task, identified by `workerId`, with an effective capability and its own budget. |
| **Request** | Typed worker → Orchestrator message asking for additional context or capability; it does not change privilege on its own. |
| **Response** | Orchestrator → worker message with bounded content, a denial or a reference to another worker. |

## 4. Configuration

### 4.1 Vanilla profiles

`hx` provides a versioned collection of profiles, initially:

| Profile | Purpose | Default write |
|---|---|---|
| `reader` | reading/locating context | none |
| `researcher` | investigation and synthesis | none |
| `code-writer` | bounded implementation | granted paths |
| `test-runner` | tests and diagnosis | `.ai/runs/**` only |
| `reviewer` | independent review | none |

Each profile contains the current agent metadata (model, prompt, runtime, tools and
skills) and a declaration of the capability ceiling. No project can redefine the ceiling
or introduce a profile with the same name. New versions of `hx` may add
profiles; removing or widening the permissions of an existing profile requires explicit
compatibility and an ADR.

### 4.2 Project policy

`.hx/workers.toml` is the auditable source of local permissions. When absent, no declarative
worker can be created. An initial configuration is:

```toml
[workers.code-writer]
base = "code-writer"
enabled = true
read_paths = ["src/**", "test/**", "docs/spec/**"]
write_paths = ["src/**", "test/**"]
allow_commands = ["bun test", "bun run tsc --noEmit", "bun run lint"]
skills = ["tdd", "implementacao"]
network = ["loopback:8317"]
max_iterations = 16

[workers.reviewer]
base = "reviewer"
enabled = true
read_paths = ["src/**", "test/**", "docs/**"]
write_paths = []
allow_commands = ["git diff", "bun test"]
skills = ["revisao-dois-eixos"]
network = ["loopback:8317"]
max_iterations = 10
```

Initial fields: `base`, `enabled`, `read_paths`, `write_paths`, `allow_commands`,
`skills`, `network`, `mounts`, `env_allowlist`, `max_iterations` and `budget`.

Validation fails at startup when there is an unknown profile, a duplicate, an absolute path,
a path that escapes the root, a capability not present in the vanilla, a command outside the ceiling,
a skill outside the ceiling, or a budget/iteration value that widens the vanilla ceiling.

Secrets do not go in this file. `env_allowlist` references only names of variables
made available by the parent process; values are neither logged nor serialized.

### 4.3 Ephemeral grants

The Orchestrator conceptually calls:

```ts
ctx.worker("code-writer", {
  task: "Implementar feature X",
  grant: {
    readPaths: ["src/billing/**", "test/billing/**"],
    writePaths: ["src/billing/**", "test/billing/**"],
    skills: ["tdd"],
  },
});
```

The grant is valid until the worker finishes and is not saved as policy. Paths are
subsets of the project policy; tools, network, mounts, environment, skills,
iterations and budget can never exceed it. Delegable fields are defined by the vanilla
profile. The error for an empty intersection is deterministic and prevents the spawn before
calling a model.

## 5. Capability resolution and application

For each dimension, the effective capability is `vanilla ∩ projeto ∩ grant`:

- lists of paths, commands, tools, skills, network, mounts and variables: intersection;
- numeric budget and iteration limits: positive minimum; `0` keeps the current
  semantics of a disabled ceiling only if all levels allow `0`;
- `enabled`: all levels must allow it;
- absence of a grant on a field means "do not restrict beyond the policy"; it never
  means implicit permission.

Execution uses the effective capability to build the `ToolRegistry`, the command
allowlist and the `ai-jail` configuration. The project root is writable only for the
effective write paths; other paths are read-only or invisible. The network starts
denied; `loopback:8317` is an explicit exception for CLIProxy. `$HOME` is private.
`~/.claude` can only be a read-only mount when the vanilla profile allows
`runtime = "claude_agent"` and the project policy declares it.

`hx doctor` reports enabled profiles and maximum effective capabilities, without printing
environment values or sensitive external mount paths.

## 6. Worker ↔ Orchestrator mediation

Workers receive neither access to global state nor a generic tool to widen the
sandbox. The internal tool `request_orchestrator` accepts only typed messages:

```ts
type WorkerRequest =
  | { kind: "context.read_file"; path: string; reason: string }
  | { kind: "context.search"; query: string; reason: string }
  | { kind: "capability.path"; access: "read" | "write"; path: string; reason: string }
  | { kind: "capability.command"; command: string; reason: string }
  | { kind: "capability.network"; target: string; reason: string };

type OrchestratorResponse =
  | { status: "provided"; content: string; truncated: boolean }
  | { status: "granted"; grant: Record<string, unknown> }
  | { status: "denied"; reason: string }
  | { status: "delegated"; workerId: string };
```

The Orchestrator resolves requests against the policy. For an authorizable read, it prefers
to return bounded content instead of expanding the worker's sandbox. An additional grant
can only reduce the already-allowed set and requires restarting the worker in a new sandbox;
live processes do not receive a new mount/network. Writes outside the original grant, network
outside loopback, external mounts and sensitive environment variables return `denied`
in the first delivery; a future human-approval policy may handle these cases.

There is at most one pending request per worker. An invalid, repeated or off-schema request
does not reach the Orchestrator as free text and counts toward the worker's tool
limit.

## 7. Execution observability

Phase 7 **includes append-only observability per run**, because it is needed to
audit delegation, errors, retries and capability decisions. It reuses the `EventLog`
and `.ai/runs/<runId>/events.jsonl`; it does not create a database, queue or dashboard.

Every new event has `runId`, `ts`, `workerId` when applicable, `profile`, `phase` and
a monotonic `sequence` per run. Content fields are truncated and never include
`env` values, credentials, content of external mounts or tool arguments/results
outside the privacy policy of SPEC-0010.

| Event | Minimum fields | When |
|---|---|---|
| `worker_spawned` | `workerId`, `profile`, `capabilitySummary`, `grantSummary` | valid intersection and before starting |
| `worker_started` | `workerId`, `runtime`, `attempt` | process/loop started |
| `worker_iteration` | `workerId`, `iteration`, `usage` | end of each agent turn |
| `worker_message_requested` | `workerId`, `requestKind`, `target`, truncated `reason` | worker sends a typed request |
| `orchestrator_message_responded` | `workerId`, `status`, `responseKind`, truncated `reason` | Orchestrator responds |
| `worker_retry_scheduled` | `workerId`, `attempt`, `cause`, `delayMs` | retry classified and authorized |
| `worker_failed` | `workerId`, `cause`, `attempt`, `retryable` | terminal error or before a retry |
| `worker_completed` | `workerId`, `outcome`, `spend`, `iterations` | worker finishes |
| `worker_capability_denied` | `workerId`, `requestKind`, `policyReason` | policy denies a request |

Retries belong only to the Orchestrator, with a deterministic per-profile policy: maximum
attempts, retryable causes (`timeout`, transient model error or allowed I/O)
and bounded backoff. A policy, budget, schema, denied-tool or failing-test failure
does not get an automatic retry. The workflow's `state.json` starts recording active/finished
workers, attempts and message IDs, but still has no resumption after a crash.

`report.json` gains a summary of workers: profile, summarized grant, final state,
attempts, spend and a reference to the events. Existing exporters receive the events
as subscribers; `MemoryExporter` keeps its conservative allowlist and does not export
message content by default.

## 8. Implementation slicing

| Increment | Delivery | Exit criterion |
|---|---|---|
| **7a — Model and config** | `WorkerProfile`, parser/validator for `.hx/workers.toml`, vanilla profiles and `hx doctor` | invalid config fails before starting a worker; project only restricts vanilla |
| **7b — Grants and sandbox** | resolution by intersection, effective tool registry, `ai-jail` per worker | worker does not read/write/execute/connect outside the effective scope |
| **7c — Mediation and events** | `request_orchestrator`, state, retries and structured events | requests/responses/errors/retries appear in `events.jsonl` and `report.json` without secrets |
| **7d — Operational MCP** | example `.mcp.json` using `ai-jail -- hx mcp`; safe MCP session ceiling | Claude Code → hx delegation does not run without a sandbox and respects the three session ceilings |

## 9. Acceptance criteria

| ID | Criterion | How to verify |
|---|---|---|
| F28 | The vanilla profile defines tools, skills, sandbox, budget and delegable fields; the project cannot widen it. | `test/workers/acceptance.test.ts`: "F28: perfil vanilla declara teto…", "F28: projeto não amplia o orçamento…", "F28: grant só especializa campos delegáveis…" |
| F29 | `.hx/workers.toml` is validated at startup and policy errors prevent the spawn. | `acceptance.test.ts`: "F29: política inválida impede o spawn…", "F29: Orchestrator valida .ai/workers.toml no startup do run" |
| F30 | The effective capability is the intersection of vanilla/project/grant; an empty intersection fails deterministically. | `test/workers/capabilities.test.ts`: "restringe política com grant", "rejeita grant que amplia", "falha com interseção vazia de ferramentas" |
| F31 | Each worker runs in a sandbox derived from the effective capability; unauthorized paths, network and environment are inaccessible. | `acceptance.test.ts`: the 7 tests "F31: …" (jail derived from the capability, filtered env, paths, network, fail closed, `claude_agent`); `test/operations/jail.test.ts` |
| F32 | The worker has no tool to elevate privileges; requests to the Orchestrator are typed and validated. | `acceptance.test.ts`: "F32: pedido fora do schema é negado e não há ferramenta de elevação" |
| F33 | Additional context returns bounded content when possible; widening the sandbox requires a new worker and a permissive policy. | `acceptance.test.ts`: "F33: contexto adicional volta truncado e ampliação exige novo worker" |
| F34 | Spawn, turns, messages, denials, failures, retries and completion emit structured events per worker. | `acceptance.test.ts`: "F34: cada turno do worker emite worker_iteration com uso", "F34/F36: erro transitório gera retry único…" |
| F35 | Events, `state.json` and `report.json` do not serialize secrets, environment values or sensitive I/O. | `acceptance.test.ts`: "F35: eventos do worker não serializam valores de ambiente nem I/O longo"; `test/orchestrator/worker-state.test.ts`: "C4: …(F35)" |
| F36 | Retry only happens for explicitly retryable causes and respects the per-profile/budget ceiling. | `acceptance.test.ts`: "F36: erro não retryable não recebe retry", "F36: max_retries = 0 …", "F34/F36: …" |
| F37 | **superseded by SPEC-0013 Q56 (A57, ADR-0025):** the server runs outside the jail and each run applies its own. Original text: The MCP example starts `hx mcp` inside `ai-jail`; `doctor` explains missing mounts/loopback. | `test/cli.test.ts`: "exemplo MCP encapsula hx mcp em ai-jail", "hx doctor imprime a fiação…" (sandbox/mounts/network lines) |

## 10. Later phases

The telemetry of this phase is enough to reconstruct an execution by reading the run's
files, but not to operate live sessions. A phase of **session observability and
durable messaging** may, when there is real demand, add:

1. stream/fan-out of events to the TUI/Control Center and correlation of
   Claude Code ↔ `hx` sessions;
2. queryable storage, a worker/message tree and replay;
3. a durable queue and resumption after a crash, dependent on the roadmap's durable execution
   gap;
4. interactive human approval for sensitive requests;
5. streaming/cancel/steering of the `ClaudeAgentRunner`.

This separation keeps capability security from depending on UI, network, database
or interactive session.
