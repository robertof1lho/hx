# Context map: format and patterns

Open this from step 3 of `modelo-de-dominio` when the project has, or is about to have, two or
more bounded contexts. The map is an English wiki page at `docs/domain/mapa-de-contextos.md`,
created together with its first two contexts.

## File format

`hx wiki lint` reads the first column of the table whose header is `Context` (or the older
`Contexto`) as the
list of contexts. Keep that table first; the relationship table follows it.

```markdown
# Context map

| Context | Purpose | Glossary |
|---|---|---|
| Billing | Charges the customer for what was delivered; does not set prices | .ai/CONTEXT.md#billing |
| Catalog | Describes what is sold and for how much | .ai/contexts/catalog.md |

## Relations
| From (upstream) | To (downstream) | Pattern | Why |
|---|---|---|---|
| Catalog | Billing | Customer/Supplier | Billing needs the current price; Catalog prioritizes the request |
```

- **Purpose**: one sentence on what the context decides, in its own vocabulary, plus what it
  leaves to others when a reader would assume otherwise.
- **Glossary**: where its terms live (`.ai/CONTEXT.md` section or `.ai/contexts/<ctx>.md`).
- **Direction**: upstream is the side whose model the other depends on; downstream adapts.
  Symmetric patterns (Partnership, Shared Kernel, Separate Ways) list either side first.

## Relationship patterns

Record how the contexts relate today, not the relationship you want; the wish goes in a spec.

| Pattern | Direction | Use when | Consequence |
|---|---|---|---|
| Partnership | symmetric | two contexts succeed or fail together and change in lockstep | coordinated planning; joint releases |
| Shared Kernel | symmetric | a small model subset is shared verbatim (types, a library) | changes only by agreement; keep it tiny |
| Customer/Supplier | upstream → downstream | upstream weighs downstream's needs in its planning | downstream states requirements; upstream commits |
| Conformist | upstream → downstream | upstream will not adapt and translating is not worth it | downstream adopts upstream's model as is |
| Anticorruption Layer (ACL) | upstream → downstream | upstream's model would distort downstream's | downstream translates at its boundary |
| Open-host Service | upstream → many | several consumers need the same access | upstream publishes one protocol for all |
| Published Language | upstream → many | the exchange format itself is the contract | usually paired with Open-host Service |
| Separate Ways | none | integrating costs more than duplicating | each context solves it alone |

To choose: must the two release together? Equal dependency → Partnership (or Shared Kernel if
the overlap is small); one-sided → Customer/Supplier. No coordination → is upstream's model
acceptable downstream? Yes → Conformist; no → ACL. A legacy area with no clear model gets a
boundary of its own and is reached only through an ACL.

## Signals to revisit the map

- A glossary term needs two definitions: split it per context, or the boundary is wrong.
- A context's vocabulary is ambiguous inside itself: it is too large; split it.
- A simple operation needs several contexts in lockstep: they are too small; merge them.
- A spec's §Model has an invariant spanning two contexts: the relationship is missing or
  misclassified.
- A downstream context keeps breaking on upstream changes: Conformist should become ACL, or
  Customer/Supplier should be made explicit.
