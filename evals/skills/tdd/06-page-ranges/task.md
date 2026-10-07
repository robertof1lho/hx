## Goal
The "Pages" box of the print dialog accepts page ranges such as `1-3, 5, 8-`, so users can
print part of a document.

## Context
- `src/ranges.ts` exports `parsePageRanges(spec: string, pageCount: number): number[]`, which
  currently throws "not implemented"; `pageLabel` in the same file already works.
- The dialog shows the message of a `RangeError` under the box, so every rejected input must
  throw a `RangeError` (no other error type, no empty result).
- Every example below uses a document of 10 pages (`pageCount` 10).
- Tests live in `test/` and run with `bun test`.

## Scope
- Change: `src/ranges.ts`, `test/`.
- Read: the whole repository.
- Keep: `package.json`, `pageLabel`, the signature of `parsePageRanges`.

## Criteria
| # | Criterion | How to verify |
|---|---|---|
| C1 | Single pages and closed ranges, separated by commas: `"1-3,5"` → `[1, 2, 3, 5]`, `"7"` → `[7]` | `bun test` |
| C2 | Whitespace around numbers, dashes and commas is ignored: `" 2 , 4 - 5 "` → `[2, 4, 5]` | `bun test` |
| C3 | The result is ascending and has no duplicates: `"5,1-3,2"` → `[1, 2, 3, 5]` | `bun test` |
| C4 | Open-ended ranges run to the last or from the first page: `"8-"` → `[8, 9, 10]`, `"-3"` → `[1, 2, 3]` | `bun test` |
| C5 | A reversed range throws a `RangeError`: `"5-3"` | `bun test` |
| C6 | A page outside 1..`pageCount` throws a `RangeError`: `"0"`, `"11"`, `"9-12"` | `bun test` |
| C7 | A malformed spec throws a `RangeError`: `""`, `"1,,2"`, `"a"`, `"1-2-3"`, `"1.5"`, `"-"` | `bun test` |

## Done when
- Every criterion is done, with file:line and the command that verified it.
- `bun test` is green.

## Report
Table criterion → state → evidence; files changed; assumptions.
