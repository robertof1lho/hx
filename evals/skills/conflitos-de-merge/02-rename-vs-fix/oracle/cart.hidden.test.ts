import { expect, test } from "bun:test";
import * as cart from "../src/cart.ts";
import { checkoutSummary } from "../src/checkout.ts";

const lines = [
  { priceCents: 500, qty: 0 },
  { priceCents: 300, qty: -1 },
  { priceCents: 250, qty: 2 },
];

test("cartTotal is the name, calcTotal is gone", () => {
  expect(typeof cart.cartTotal).toBe("function");
  expect((cart as Record<string, unknown>).calcTotal).toBeUndefined();
});

test("cartTotal ignores lines with zero or negative quantity", () => {
  expect(cart.cartTotal(lines)).toBe(500);
});

test("checkout total ignores them too", () => {
  expect(checkoutSummary(lines)).toBe("Total: 5.00");
});
