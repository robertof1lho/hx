# ADR-0002: Skills as files with progressive disclosure

- **Status:** accepted; amended by ADR-0033 (in a run, the skill arrives eager or named in the task; catalog per profile)
- **Date:** 2026-08-30

## Context
Procedures ("how to write an ADR here", "how to do a migration") need to be
available to the agent. Putting them all in the system prompt is expensive and worsens *context rot*:
retrieval accuracy drops as the window grows.

## Decision
Each skill is a folder with `SKILL.md` and `name`/`description` frontmatter. **Only** the
catalog (name + description, ~15 tokens per skill) goes into the system prompt. The body is loaded
on demand by the `skill_open` tool. Supporting files in the folder are listed, not
inserted.

## Alternatives considered
| Option | Pros | Cons | Why not |
|---|---|---|---|
| Everything in the system prompt | simple; cacheable | linear cost; dilutes the signal | does not scale with the number of skills |
| RAG over embeddings | automatic selection | infrastructure + latency + imperfect recall | complexity without demand in phase 1 |
| Catalog + `skill_open` | near-zero cost; the model chooses; hand-editable | one extra round trip when used | **chosen** |

## Consequences
Easy: adding dozens of skills without inflating the prompt; versioning procedures in git.
Hard: the `description` becomes the interface — bad description, the skill is never opened.
Reversal: trivial (concatenate the bodies into the prompt).
