---
name: adr
description: How to record an architectural decision (ADR) in this project. Use when the task involves a choice that is costly to reverse.
---
# Record an ADR

Only create an ADR when the decision is **costly to reverse**: database choice, module
boundary, public contract format, structural dependency. A decision reversible in an
afternoon does not become an ADR — it becomes a note.

## Procedure
1. Create it with `hx wiki new adr "<title>"`: it numbers the file, fills the template
   below, updates `docs/index.md` and logs it. Do not hand-number.
2. Fill the sections; keep the header bullets (`Status`, `Data`) — `hx wiki lint` checks them.
3. Reference the ADR in the task's final summary.
4. If it replaces an earlier ADR, add `- **Supersede:** ADR-XXXX` and mark the old one
   `substituído por ADR-NNNN` (see the `wiki` skill).

## Template
```markdown
# ADR-NNNN: <title>

- **Status:** proposta | aceito | substituído por ADR-XXXX
- **Data:** YYYY-MM-DD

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
