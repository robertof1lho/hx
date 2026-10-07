# Context map: format and patterns

Open this from step 2 of `modelo-de-dominio` when the project has, or is about to have, two or
more bounded contexts. The map is a wiki page in pt-BR at `docs/domain/mapa-de-contextos.md`;
create it only together with its first two contexts.

## File format

`hx wiki lint` reads the first column of the table whose header starts with `Contexto` as the
list of contexts. Keep that table first; the relationship table follows it.

```markdown
# Mapa de contextos

| Contexto | Propósito | Glossário |
|---|---|---|
| Faturamento | Cobra o cliente pelo que foi entregue | .ai/CONTEXT.md#faturamento |
| Catálogo | Descreve o que se vende e por quanto | .ai/contexts/catalogo.md |

## Relações
| De (upstream) | Para (downstream) | Padrão | Por quê |
|---|---|---|---|
| Catálogo | Faturamento | Customer/Supplier | Faturamento precisa do preço vigente; Catálogo prioriza o pedido |
```

- **Propósito**: one sentence on what the context decides, in its own vocabulary.
- **Glossário**: where its terms live (`.ai/CONTEXT.md` section or `.ai/contexts/<ctx>.md`).
- **Direction**: upstream is the side whose model the other depends on; downstream adapts.
  Symmetric patterns (Partnership, Shared Kernel, Separate Ways) list either side first.

## Relationship patterns

Pick the pattern that describes how the teams and models actually relate today, not the
one you wish for; record the wish in a spec.

| Pattern | Direction | Use when | Consequence |
|---|---|---|---|
| Partnership | symmetric | two contexts succeed or fail together and change in lockstep | coordinated planning; joint releases |
| Shared Kernel | symmetric | a small model subset is shared verbatim (types, a library) | the shared part changes only by agreement; keep it tiny |
| Customer/Supplier | upstream → downstream | downstream's needs are weighed in upstream's planning | downstream states requirements; upstream commits to them |
| Conformist | upstream → downstream | upstream does not accommodate downstream, and translating is not worth it | downstream adopts upstream's model as is |
| Anticorruption Layer (ACL) | upstream → downstream | upstream's model would distort downstream's | downstream translates at its boundary; the foreign model stays out |
| Open-host Service | upstream → many | several consumers need the same access | upstream publishes one protocol for all |
| Published Language | upstream → many | the exchange format itself is the contract (schema, documented events) | usually paired with Open-host Service |
| Separate Ways | none | integration costs more than duplication | no relationship row beyond this one; each context solves it alone |

## Signals to revisit the map

- A glossary term needs two definitions: split it per context, or the boundary is wrong.
- A spec's §Modelo has an invariant spanning two contexts: the relationship is missing or
  misclassified.
- A downstream context keeps breaking on upstream changes: Conformist should become ACL, or
  Customer/Supplier should be made explicit.
