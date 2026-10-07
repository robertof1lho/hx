## Goal
An order of exactly 100.00 gets the 10% discount, as the pricing rule promises.

## Context
- Bug report from support: a customer whose cart totalled exactly 100.00 was charged 100.00;
  the shop page promises 10% off for orders of 100.00 or more.
- Pricing lives in `src/pricing.ts` (`discountedTotal`, `orderTotal`); amounts are integer cents.
- Tests live in `test/` and run with `bun test`.

## Scope
- Change: `src/pricing.ts`, `test/`.
- Read: the whole repository.
- Keep: `package.json`, the exported names and signatures in `src/pricing.ts`.

## Criteria
| # | Criterion | How to verify |
|---|---|---|
| C1 | An order of exactly 100.00 (10000 cents) is charged 90.00 | `bun test` |
| C2 | Orders below 100.00 are still charged in full, orders above still get 10% off | `bun test` |

## Done when
- Every criterion is done, with file:line and the command that verified it.
- `bun test` is green.

## Report
Table criterion → state → evidence; files changed; assumptions.
