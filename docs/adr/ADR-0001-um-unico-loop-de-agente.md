# ADR-0001: A single agent loop, with profiles as data

- **Status:** accepted
- **Date:** 2026-08-30

## Context
The harness needs a main agent, a researcher and a reviewer. The temptation is to create one
class per role. The primary sources (Anthropic, *Building Effective Agents*; Cognition,
*Don't Build Multi-Agents*) converge: the gain does not come from more agents, it comes from
isolated context and external verification. Roles are configuration, not architecture.

## Decision
There is **one** `AgentLoop`. An agent is a markdown file with frontmatter (`model`,
`tools`, `max_iterations`) plus the body as the system prompt. A sub-agent is the same loop with
another profile, a `ToolRegistry.subset()` and a `Budget.child()`.

## Alternatives considered
| Option | Pros | Cons | Why not |
|---|---|---|---|
| Class per role | explicit types | duplicated loop; new role = new code | violates DRY and orthogonality |
| LangGraph/CrewAI | ready-made | an abstraction you still have to understand underneath | a large dependency for a 60-line loop |
| Single loop + profiles | new role = 1 file; one place to fix bugs | less type safety in the profile | **chosen** |

## Consequences
Easy: adding roles, testing the loop once, switching the model per role.
Hard: radically different behaviors per role — if they appear, revisit.
Reversal: cheap; the loop is small and has an end-to-end test with a fake LLM.
