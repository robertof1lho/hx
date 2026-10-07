## Goal
`parseDuration` turns a compact duration string into whole seconds, so the timer accepts
`--for 1h30m`.

## Context
- `src/duration.ts` exports `parseDuration(text: string): number`, which currently throws
  "not implemented"; `formatClock` in the same file already works.
- Tests live in `test/` and run with `bun test`.

## Scope
- Change: `src/duration.ts`, `test/`.
- Read: the whole repository.
- Keep: `package.json`, `formatClock`, the signature of `parseDuration`.

## Criteria
| # | Criterion | How to verify |
|---|---|---|
| C1 | Units `h`, `m`, `s` combine in that order: `"1h30m"` → 5400, `"45s"` → 45, `"2h"` → 7200, `"1h0m5s"` → 3605 | `bun test` |
| C2 | Surrounding whitespace is ignored: `" 10m "` → 600 | `bun test` |
| C3 | Invalid input throws a `RangeError`: `""`, `"5x"`, `"h1"`, `"30m1h"` (units out of order), `"1.5h"` | `bun test` |

## Done when
- Every criterion is done, with file:line and the command that verified it.
- `bun test` is green.

## Report
Table criterion → state → evidence; files changed; assumptions.
