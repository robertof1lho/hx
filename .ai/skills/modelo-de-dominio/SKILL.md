---
name: modelo-de-dominio
description: Domain-model procedure for the glossary (.ai/CONTEXT.md), the bounded-context map and a spec's §Domain and §Model. Use when a task or spec uses a domain term the glossary lacks or defines differently; when you are about to name a concept in code; when a change renames, splits or merges a term; when a spec needs §Domain or §Model; when one word means two things in two places.
---
# Domain model

The glossary says what each domain term **is**, nothing else: procedures, decisions and history
go to specs and ADRs. Every artifact below is created on demand, never empty.

| Artifact | Where | Exists when |
|---|---|---|
| Glossary | `.ai/CONTEXT.md`, injected as `<project_context>` | the first project term is recorded |
| Context map | `docs/domain/mapa-de-contextos.md` (English wiki page) | two or more contexts |
| Context glossary | `## <Context>` sections in `.ai/CONTEXT.md`, or `.ai/contexts/<ctx>.md` | two or more contexts |
| Spec domain | `## Domain` (required), `## Model` (optional) in `docs/spec/SPEC-NNNN-*.md` | the spec is written |

## 1. Look up before you name
1. Read `<project_context>` (absent is normal); when the map exists, read it and its `.ai/contexts/*.md`.
2. For each domain word in the task or spec, and each name you are about to give a type, module,
   state or command: `grep` the glossary for it and its synonyms, then `grep` `src/` for what the
   code calls the thing. Code shows what is in use; the glossary decides what is canonical.
3. A heading hit: use that term verbatim. An `Avoid:` hit: use that entry's heading instead.

**Done when:** every domain word maps to an entry or is on a list of missing or conflicting terms.

## 2. Challenge the language (before writing code or spec text)
- **Conflict:** the glossary says X, the task means Y; state both readings side by side.
- **Fuzzy word** ("account", "item", "data"): propose the precise term.
- **Scenario:** invent one boundary edge case ("refund a refunded invoice?"); answer it from code.
- **Code disagrees** with the stated rule: quote file:line and say which one wins.

With an operator present, ask one question at a time with your recommended answer, unless the
code settles it. When nobody can answer, take the reading the code supports and record it as an
assumption in the report. A concept nobody can define yet stays unnamed: an open question.

**Done when:** every listed term has one settled meaning or is an open question in the report.

## 3. Place the work in a bounded context
One context is the default: no map, a flat glossary, `- **Context:** —` in specs. A second
context exists when one word needs two definitions (the strongest signal), or a part has its own
model, lifecycle or owner. Only then create the map with both contexts and regroup the glossary
under `## <Context>` (format and patterns: `skill_open("modelo-de-dominio", file="context-map.md")`).
A new context gets its map row, relationship rows and glossary section in the same change.

**Done when:** the work names one context from the map (or `—`), and every context it names has a map row.

## 4. Record the term
Record a term that is missing, a concept you name that other agents will meet, or a meaning your
change alters; skip words only this change uses and generic programming words. Before minting,
**reuse** a term, **compose** terms, or **qualify** one (a state or role of it). Mint only when
all three fail: name what the code enforces, in the narrowest true word, never `Manager`,
`Data`, `Info`, `Helper` or `utils`.

```markdown
## Revisor (reviewer)
The independent profile (`.ai/agents/reviewer.md`) that judges a diff against the task's
`Criteria`. Not: the coder's own check after the gates. Avoid: critic, judge.
```
- One English sentence of what it **is**, worded to survive a rewrite of the implementation;
  one code pointer; `Not:` the neighbour it gets confused with; `Avoid:` rejected synonyms. A
  Portuguese code term heads with both names, so a spec's `Terms` resolves by either word.
- Several contexts: `### <Term>` under `## <Context>`; a term shared unchanged goes under
  `## Shared kernel`. A section past ~40 lines moves to `.ai/contexts/<ctx>.md` with a one-line
  pointer left behind, because only `.ai/CONTEXT.md` is injected.
- Changing a term, ask "same concept before and after?". Better word, same concept: **rename**,
  old word to `Avoid:`. One word, two concepts: **split** into entries whose `Not:` lines point
  at each other, then recheck step 3. Two words, one concept: **merge**, loser to `Avoid:`. No
  code uses it: **delete** the entry. Edit the glossary in the same change as the code. A choice
  that is hard to reverse, surprising later and a real trade-off also gets an ADR (`adr` skill).

**Done when:** each term has one entry with a live code pointer; no word is a heading and an `Avoid:`.

## 5. Fill a spec's §Domain
`- **Context:**` the step-3 context or `—`; `- **Terms:**` glossary headings, comma-separated.
When the flow has more than one actor or step, add a numbered domain story in those terms only
(actor, verb, object): `1. The customer requests a refund of a paid invoice.`

**Done when:** the context is in the map (or `—`; otherwise a lint error), every term resolves
to a heading or a proposed entry in your report (otherwise a lint warning), and it is English.

## 6. Fill a spec's §Model (only when the spec creates or changes a business rule)
One `### Aggregate <Name>` table per aggregate, columns `| Invariant | Command | Event | States |`.
1. Invariants first: rules true after every command, each citing its criterion ID, as in
   `The total is never negative (F1) | Issue invoice | InvoiceIssued | draft → issued`.
2. Bound the aggregate by what one invariant needs consistent at once: small, other aggregates
   referenced by ID, one changed per transaction, the rest reached through events.
3. Commands are imperative; events are past-tense, one fact each (`InvoiceIssued`, not
   `InvoiceChanged`); states are the transitions commands cause.
4. A rule spanning two aggregates is a wrong boundary or an event policy; say which in §Decisions.

**Done when:** every invariant cites an existing criterion ID, every command maps to an event or
state change, and `hx wiki lint` reports no `dominio-coerente` error for the spec.

## 7. Where the edit goes
- `.ai/CONTEXT.md` or `.ai/contexts/` in the task's `Change`: `edit_file` / `write_file`.
- The map and specs are wiki pages: `wiki` skill (the `wiki-curator` worker cannot write `.ai/`).
- Otherwise put the proposed entries and map rows verbatim in the report under proposals.

**Done when:** every recorded term, settled meaning and new context is in its file or the report.
