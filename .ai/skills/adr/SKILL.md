---
name: adr
description: How to record an architectural decision (ADR) in this project. Use when the task involves a choice that is costly to reverse.
---
# Record an ADR

Only create an ADR when the decision is **costly to reverse**: database choice, module
boundary, public contract format, structural dependency. A decision reversible in an
afternoon does not become an ADR — it becomes a note.

## Procedure
1. Find the next number: `find_files` on `docs/adr/*.md`.
2. Create `docs/adr/ADR-NNNN-title-in-kebab-case.md` with the template below.
3. Reference the ADR in the task's final summary.

## Template
```markdown
# ADR-NNNN: <title>

- **Status:** proposed | accepted | superseded by ADR-XXXX
- **Date:** YYYY-MM-DD

## Context
What forces the decision. Facts and constraints, not opinions.

## Decision
What was decided, in the active voice: "We will use X".

## Alternatives considered
| Option | Pros | Cons | Why not |

## Consequences
What gets easier and what gets harder. Include the cost of reversal.
```

Keep it under a page. An ADR that nobody reads is wasted tokens.
