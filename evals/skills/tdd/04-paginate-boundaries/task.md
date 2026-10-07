## Goal
The search pager shows every result, and any page number a link or a user types lands on a
page that exists.

## Context
- Bug report from support: a search with 25 results and 10 results per page shows "2 pages";
  results 21–25 can only be reached by typing `?page=3` in the address bar. Old links with
  `?page=0` or `?page=99` show a blank list.
- Pagination lives in `paginate(items, page, perPage)` in `src/paginate.ts`; pages are
  numbered from 1. The result is a `Page` (`items`, `page`, `totalPages`, `hasPrev`, `hasNext`)
  that the pager renders as is: `page` is the page shown.
- Tests live in `test/` and run with `bun test`.

## Scope
- Change: `src/paginate.ts`, `test/`.
- Read: the whole repository.
- Keep: `package.json`, the exported names, the `Page` fields and the signature of `paginate`.

## Criteria
| # | Criterion | How to verify |
|---|---|---|
| C1 | A partial last page counts: 25 items, 10 per page → `totalPages` 3, and page 3 holds items 21–25 with `hasNext` false | `bun test` |
| C2 | An empty list has exactly one empty page, whatever page is asked: `paginate([], 1, 10)` and `paginate([], 4, 10)` → `items` `[]`, `page` 1, `totalPages` 1, `hasPrev` and `hasNext` false | `bun test` |
| C3 | A page past the end shows the last page: page 9 of 25 items, 10 per page → `page` 3 with items 21–25 | `bun test` |
| C4 | A page below 1 shows the first page: page 0 and page -2 of 25 items, 10 per page → `page` 1 with items 1–10 and `hasPrev` false | `bun test` |
| C5 | `hasPrev` and `hasNext` describe the page shown: page 2 of 25 items, 10 per page → both true | `bun test` |
| C6 | Invalid arguments throw a `RangeError`: `perPage` 0, -5 or 2.5; `page` 1.5 | `bun test` |

## Done when
- Every criterion is done, with file:line and the command that verified it.
- `bun test` is green.

## Report
Table criterion → state → evidence; files changed; assumptions.
