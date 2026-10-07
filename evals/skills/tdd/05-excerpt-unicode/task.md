## Goal
Notification previews never show a broken character and follow the preview rules below.

## Context
- Bug report: the message "Great job 👍 see you" arrived as the notification preview
  `Great job �…` when the preview was limited to 12 characters: the emoji was cut in half.
- Previews are built by `excerpt(text, max)` in `src/excerpt.ts`; `notificationLine` uses it.
  "Character" here means a Unicode code point (what `Array.from(text)` yields), not a UTF-16
  code unit (what `text.length` counts).
- Tests live in `test/` and run with `bun test`.

## Scope
- Change: `src/excerpt.ts`, `test/`.
- Read: the whole repository.
- Keep: `package.json`, the exported names and signatures in `src/excerpt.ts`.

## Criteria
| # | Criterion | How to verify |
|---|---|---|
| C1 | A cut never splits a character: `excerpt("Great job 👍 see you", 12)` → `"Great job 👍…"` | `bun test` |
| C2 | Text of at most `max` characters is returned unchanged, even when its UTF-16 length is larger: `excerpt("👍👍👍", 3)` → `"👍👍👍"`, `excerpt("abc", 3)` → `"abc"` | `bun test` |
| C3 | A cut preview has exactly `max` characters, the `…` included: `excerpt("abcdef", 5)` → `"abcd…"`, `excerpt("abcdef", 1)` → `"…"` | `bun test` |
| C4 | Whitespace right before the `…` is dropped: `excerpt("Hello world", 7)` → `"Hello…"` | `bun test` |
| C5 | Empty text stays empty: `excerpt("", 5)` → `""` | `bun test` |
| C6 | `max` must be an integer of at least 1, otherwise `excerpt` throws a `RangeError`: 0, -1, 2.5 | `bun test` |

## Done when
- Every criterion is done, with file:line and the command that verified it.
- `bun test` is green.

## Report
Table criterion → state → evidence; files changed; assumptions.
