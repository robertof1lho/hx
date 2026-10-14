# ADR-0016: Workers with declarative capabilities

- **Status:** accepted; amended by ADR-0028 (the command and network ceiling comes from the project)
- **Date:** 2026-09-12
- **Related:** ADR-0007, ADR-0009, ADR-0011, ADR-0013, SPEC-0010

## Context

The current profiles in `.ai/agents/*.md` describe model, tools and prompt, but
do not constitute a verifiable boundary for filesystem, network, environment or tools.
When delegating subtasks, prompts are not a security boundary: the worker needs to
receive only the capabilities it needs and must not be able to widen them.

Projects also need an auditable view of each role's permissions without
copying whole profiles or changing `hx`'s code.

## Decision

`hx` will have **vanilla** profiles versioned by the product. Each profile defines the
capability ceiling and the fields that a grant can specialize. Each project declares, in
`.hx/workers.toml` (in projects predating `hx init`, the `workers.toml` in `.ai/`), which profiles it enables and their local restrictions.

The Orchestrator creates a worker with a task and an ephemeral grant. The effective capability
is the intersection of the vanilla profile, the project policy and the task grant:

```
capacidade efetiva = vanilla ∩ projeto ∩ grant
```

The project and the grant only restrict. A grant does not create a tool, skill, mount,
write permission or network access absent from the vanilla profile. The worker does not
widen itself: requests for context or capability go as a typed message to the
Orchestrator, which replies with limited content, denies, or starts another worker with
a suitable profile.

The set includes tools, authorized skills, commands, read/write paths,
network, mounts, allowed environment, budget and iteration limit. Execution uses the
`ai-jail` perimeter; policies are converted into mounts and network before the
worker process starts.

## Alternatives considered

| Option | Why not |
|---|---|
| Only per-agent frontmatter | mixes product defaults with local policy and does not limit the sandbox verifiably |
| Permissions entirely per task | repeats policies, makes auditing harder and favors excessive grants |
| Allow the grant to widen the profile | turns the Orchestrator into a privilege escalator and breaks least privilege |
| Worker asks the user for access directly | there is no central policy, uniform record or consistent decision |

## Consequences

**Positive:** capabilities per role become visible and reviewable; tasks receive
minimal scope; the same profile behaves predictably across projects; all
widening requests cross an observable boundary.

**Costs:** the configuration needs rigorous validation; some previously implicit flows
will need to declare paths and commands; vanilla profiles become a compatible contract
across `hx` versions.

**Not decided here:** human approval for sensitive capabilities is project
policy and will be formalized in SPEC-0011. Replay, dashboard and session streaming are
not needed to enforce capabilities and stay outside this decision.
