import { expect, test } from "bun:test";
import { cartTotal } from "../src/cart.ts";
import { checkoutSummary } from "../src/checkout.ts";

test("sums price times quantity", () => {
  expect(
    cartTotal([
      { priceCents: 250, qty: 2 },
      { priceCents: 100, qty: 1 },
    ]),
  ).toBe(600);
});

test("checkout shows the total", () => {
  expect(checkoutSummary([{ priceCents: 1_999, qty: 1 }])).toBe("Total: 19.99");
});

test("ignores lines with zero or negative quantity", () => {
  expect(
    cartTotal([
      { priceCents: 500, qty: 0 },
      { priceCents: 300, qty: -1 },
      { priceCents: 100, qty: 1 },
    ]),
  ).toBe(100);
});
