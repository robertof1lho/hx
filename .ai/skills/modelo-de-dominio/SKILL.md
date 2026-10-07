---
name: modelo-de-dominio
description: Domain-model procedure for the glossary (.ai/CONTEXT.md), the bounded-context map and a spec's §Domínio and §Modelo. Use when a task uses a domain term the glossary lacks or defines differently; when you name a new concept in code; when a change alters what a term means; when a spec needs its §Domínio or §Modelo; when the same word starts meaning different things in two parts of the system.
---
# Domain model

## Contents
1. Read the vocabulary first · 2. Place the work in a bounded context · 3. Decide what to record · 4. Write the glossary entry · 5. Fill a spec's §Domínio · 6. Fill a spec's §Modelo · 7. Where the edit goes

Four artifacts carry the domain. The rule for all of them: **create on demand, never empty**.
A file or section exists only once it has a real entry; a template with blanks is noise every
later agent has to read.

| Artifact | Where | Exists when |
|---|---|---|
| Glossary | `.ai/CONTEXT.md` (hx injects it as the project-context block, right after `AGENTS.md`) | the first project-specific term is recorded |
| Per-context glossary | `## <Context>` sections in `.ai/CONTEXT.md`; a context moves to `.ai/contexts/<context>.md` when its section outgrows the file | the project has two or more bounded contexts |
| Context map | `docs/domain/mapa-de-contextos.md` (pt-BR wiki page) | the project has two or more bounded contexts |
| Spec domain | `## Domínio` (required in new specs) and `## Modelo` (optional) in `docs/spec/SPEC-NNNN-*.md` | the spec is written |

`hx wiki lint` checks them together (rule `dominio-coerente`, SPEC-0016 D8): every context a
§Domínio names is in the map, every term it lists is a heading in the glossary, and every
invariant in §Modelo cites a criterion ID.

## 1. Read the vocabulary first

1. Read the project-context block in your context; when it is absent, `read_file
   .ai/CONTEXT.md` (no file is the normal case for a new project). When
   `docs/domain/mapa-de-contextos.md` exists, read it and the `.ai/contexts/*.md` files it
   points to.
2. Map each domain word in the task (`Goal`, `Criteria`) or in the spec to its entry.

**Done when:** every domain term maps to an entry, or is on a list of missing or conflicting
terms.

## 2. Place the work in a bounded context

A bounded context is the boundary inside which one model and one meaning per term hold.

1. One context is the default. The project has no map; §Domínio says `- **Contexto:** —`; the
   glossary is flat (`## <Term>` entries).
2. A second context appears when the same word means different things in two parts of the
   system, or a part has its own model, lifecycle or owner. Only then create the map with both
   contexts and their relationship, and regroup the glossary by context.
   `skill_open("modelo-de-dominio", file="context-map.md")` has the map format and the context
   mapping patterns.
3. A new context in an existing map gets its row, its relationship rows and its glossary
   section in the same change.

**Done when:** the work names exactly one context from the map (or `—` with no map), and every
context named anywhere in the change has a map row.

## 3. Decide what to record

Record a glossary entry when, during the task:

- a domain term appears that has no entry;
- you name a new concept in code (type, module, state) that other agents will meet;
- your change alters what an existing term means.

Skip terms that only this change uses, and generic programming words.

**Done when:** every missing, new or changed term from step 1 and from your diff is marked
record or skip.

## 4. Write the glossary entry

Format: heading with the term, one-sentence definition, where it lives in the code, and the
term it contrasts with when one exists.

```markdown
## Eager skill
A skill whose body is concatenated into the system prompt when the profile is built
(`eager_skills` in the frontmatter). See `src/skills/loader.ts`. Contrast with lazy skill,
loaded on demand through `skill_open`.
```

- One context: `## <Term>` in `.ai/CONTEXT.md`. Several contexts: `### <Term>` under the
  `## <Context>` section; a term both contexts share unchanged goes under `## Shared kernel`.
- A context section that grows past ~40 lines moves to `.ai/contexts/<context>.md` (same
  entry format), leaving one line in `.ai/CONTEXT.md` that points to it, because only
  `.ai/CONTEXT.md` is injected.
- English (`.ai/PROMPTING.md`); identifiers verbatim; Portuguese code terms keep their name
  followed by the English meaning.
- When a term changed meaning, rewrite its entry in the same change as the code.
- Use the recorded term in identifiers, in the spec and in your report from then on.
- A naming decision that is expensive to reverse also gets an ADR (`wiki` skill).

**Done when:** each recorded term has exactly one entry, and the entry's code pointer exists.

## 5. Fill a spec's §Domínio

```markdown
## 2. Domínio
- **Contexto:** Faturamento
- **Termos:** Fatura, Estorno, Cliente

1. O cliente solicita o estorno de uma fatura paga.
2. O faturamento registra o estorno e emite o evento EstornoRegistrado.
```

1. `Contexto`: the context from step 2, or `—`.
2. `Termos`: comma-separated, each one a glossary heading (or recorded by step 4).
3. Optional domain story: numbered sentences, actor-verb-object, using only the listed terms.
   Write it when the flow has more than one actor or step.

**Done when:** the context is in the map (or `—`), every listed term resolves to a glossary
heading or to a proposed entry in your report, and the page is pt-BR.

## 6. Fill a spec's §Modelo (only when the spec creates or changes a business rule)

One table per aggregate, under `### Agregado <Name>`, reduced from the aggregate design canvas:

```markdown
### Agregado Fatura
| Invariante | Comando | Evento | Estados |
|---|---|---|---|
| O total nunca fica negativo (F1) | Emitir fatura | FaturaEmitida | rascunho → emitida |
| Fatura emitida não muda de itens (F2) | Estornar | EstornoRegistrado | emitida → estornada |
```

1. List the invariants first: rules that must hold after every command. Each one cites the
   criterion ID that verifies it, in parentheses.
2. Draw the boundary around what one invariant needs to be consistent at once (Vernon):
   keep aggregates small, reference other aggregates by ID, change one aggregate per
   transaction, and reach other aggregates through events (eventual consistency).
3. Commands are imperative (what a caller asks); events are past-tense facts the aggregate
   emits; states are the lifecycle transitions the commands cause.
4. A rule that spans two aggregates is either a sign the boundary is wrong or a policy reacting
   to an event; write which in §Decisões.

**Done when:** every invariant cites an existing criterion ID, every command maps to at least
one event or state change, and `hx wiki lint` reports no `dominio-coerente` error for the spec.

## 7. Where the edit goes

- `.ai/CONTEXT.md` or `.ai/contexts/` in `Change`: edit with `edit_file` / `write_file`.
- `docs/domain/mapa-de-contextos.md` and specs are wiki pages: follow the `wiki` skill (the
  `wiki-curator` worker writes them; it cannot write `.ai/`).
- Otherwise: put the proposed entries and map rows, verbatim, in the final report under
  assumptions or proposals; the operator or a later task records them. A term missing from
  the glossary is only a lint warning, so a spec can land before its terms are recorded.

**Done when:** every term marked record in step 3 and every new context is in its file or in
the report.
