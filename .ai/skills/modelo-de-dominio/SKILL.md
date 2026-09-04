---
name: modelo-de-dominio
description: Build and maintain a shared domain vocabulary in .ai/CONTEXT.md. Use when a domain term is ambiguous or when a naming decision is made.
---
# Shared domain model

At the start of a project, the person requesting the task and the agent speak
different languages: one uses the business jargon, the other decodes it variable by
variable every session. A shared vocabulary solves this once and for all.

`.ai/CONTEXT.md` is that vocabulary. Short, specific to this project, without
explaining generic programming concepts.

## When to update

- A domain term came up and is not in the file.
- A naming decision was made in conversation but was not recorded.
- A term changed meaning (e.g. "active" now means something else).

## How to write an entry

Format: term → one-sentence definition → where it appears in the code.

```markdown
## Materialization cascade
When a lesson inside a section of a course gets a physical place in the file system.
See `materializer.py`. Contrast with "virtual lesson" (still without a place).
```

Prefer the domain term over the mechanical description: "materialization cascade"
instead of "when a lesson inside a section is given a place in the file system" every
time the subject comes up. This pays dividends every session: variable, function and
file names stay consistent, and the agent spends fewer tokens decoding its own domain.

## Maintenance rule

An outdated vocabulary is worse than none — it breeds false confidence. When you touch
a module whose term changed meaning, update the entry as part of the task, not
afterward.
