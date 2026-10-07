## Goal
Post slugs never contain repeated dashes, whatever punctuation and spacing the title has.

## Context
- Bug report: the post "Hello,  World!" was published at `/posts/hello---world`; the editor
  expected `/posts/hello-world`.
- Slugs are built by `slugify` in `src/slug.ts`; `postPath` uses it.
- Tests live in `test/` and run with `bun test`.

## Scope
- Change: `src/slug.ts`, `test/`.
- Read: the whole repository.
- Keep: `package.json`, the exported names and signatures in `src/slug.ts`.

## Criteria
| # | Criterion | How to verify |
|---|---|---|
| C1 | Any run of characters other than `a-z`/`0-9` becomes a single `-`: `"Hello,  World!"` → `"hello-world"`, `"a -- b"` → `"a-b"` | `bun test` |
| C2 | Slugs never start or end with `-`: `"  (Draft) Notes  "` → `"draft-notes"` | `bun test` |
| C3 | Titles that were already correct keep their slug | `bun test` |

## Done when
- Every criterion is done, with file:line and the command that verified it.
- `bun test` is green.

## Report
Table criterion → state → evidence; files changed; assumptions.
