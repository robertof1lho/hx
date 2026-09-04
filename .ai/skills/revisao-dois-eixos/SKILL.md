---
name: revisao-dois-eixos
description: Code review on two independent axes — patterns and specification — so that one does not mask the other. Use when reviewing a diff before approving it.
---
# Two-axis review

A change can pass on one axis and fail on the other: code that follows every
repository pattern but implements the wrong thing, or code that does exactly what the
task asked but breaks the project's conventions. Reporting the two axes separately
keeps one from masking the other.

Do the two passes in sequence, deliberately without mixing the judgment of one into
the other — do not assess style during the specification pass, nor scope during the
patterns pass.

## Pass 1 — Patterns

Compare the diff (`git diff`) against what the repository documents (`AGENTS.md`,
contribution guides) and against this fixed list of trouble signs — cite file and line
for each finding, and do not repeat what a deterministic tool (lint, type-check) would
already have caught:

- **Misleading name** — a function, variable or type whose name does not reveal what
  it does or holds.
- **Duplication** — the same logic appears in more than one place in the diff.
- **Feature envy** — a method touches another object's data more than its own.
- **Data clump traveling together** — the same fields appear repeated across several
  signatures — candidates to become their own type.
- **Primitive obsession** — a string or number representing a domain concept that
  deserves its own type.
- **Speculative generality** — an abstraction, parameter or hook added for a need the
  specification does not ask for.
- **Shotgun surgery** — one logical change forces edits scattered across many files in
  the diff.

Each finding is a labeled judgment ("possible feature envy"), never a categorical
violation — and a documented repository convention always wins over the list above
when they conflict.

## Pass 2 — Specification

Compare the diff against the original task (the spec, the ticket, or the instruction
received). Report: requested requirements that ended up missing or partial; behavior
in the diff that was not asked for (scope beyond what was agreed); requirements that
appear implemented but whose implementation is wrong. Cite the specification line for
each finding. If no specification is available, say so explicitly instead of inventing
one.

## Final report

Present the two passes under separate headings. Do not mix or rerank the findings
across axes — the separation exists precisely to prevent that. End with **APPROVED**
or **REJECTED** on the first line of the response: reject only for concrete, cited
problems, never for style preference. "Good enough" is the criterion, not perfection.
