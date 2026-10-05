---
name: modelo-de-dominio
description: Domain-vocabulary procedure for .ai/CONTEXT.md, the project glossary hx injects into every agent's context. Use when a task uses a domain term that the glossary lacks or defines differently; when you name a new concept in code; when your change alters what an existing term means.
---
# Shared domain model

`.ai/CONTEXT.md` is the project's glossary. When it exists, hx injects it into your context
as the project-context block, right after the project instructions (`AGENTS.md`), so every
agent of every run starts from the same vocabulary. It is short and specific to this project;
generic programming concepts stay out.

## 1. Read the vocabulary first

1. Read the project-context block in your context; when it is absent, `read_file
   .ai/CONTEXT.md` (no file is the normal case for a new project).
2. Map each domain word in the task (`Objetivo`, `Critérios`) to its entry.

**Done when:** every domain term in the task maps to an entry, or is on a list of missing or
conflicting terms.

## 2. Decide what to record

Record an entry when, during the task:

- a domain term appears that has no entry;
- you name a new concept in code (type, module, state) that other agents will meet;
- your change alters what an existing term means.

Skip terms that only this change uses, and generic programming words.

**Done when:** every missing, new or changed term from step 1 and from your diff is marked
record or skip.

## 3. Write the entry

Format: heading with the term, one-sentence definition, where it lives in the code, and the
term it contrasts with when one exists.

```markdown
## Eager skill
A skill whose body is concatenated into the system prompt when the profile is built
(`eager_skills` in the frontmatter). See `src/skills/loader.ts`. Contrast with lazy skill,
loaded on demand through `skill_open`.
```

- English (`.ai/PROMPTING.md`); identifiers verbatim.
- When the term changed meaning, rewrite its entry in the same change as the code; an outdated
  entry misleads every later run.
- Use the recorded term in identifiers and in your report from then on.
- A naming decision that is expensive to reverse also gets an ADR (`wiki` skill).

**Done when:** each recorded term has exactly one entry, and the entry's code pointer exists.

## 4. Where the edit goes

- `.ai/CONTEXT.md` in `Altere`: edit it with `edit_file`.
- Otherwise: put the proposed entries, verbatim, in the final report under assumptions or
  proposals; the operator or a later task records them.

**Done when:** every term marked record in step 2 is in `.ai/CONTEXT.md` or in the report.
