import { expect, test } from "bun:test";
import { discountedTotal, orderTotal } from "../src/pricing.ts";

test("exactly 100.00 gets the discount", () => {
  expect(discountedTotal(10_000)).toBe(9_000);
  expect(orderTotal([{ priceCents: 5_000, qty: 2 }])).toBe(9_000);
});

test("just below the threshold is charged in full", () => {
  expect(discountedTotal(9_999)).toBe(9_999);
});

test("above the threshold still gets 10% off, rounded to the cent", () => {
  expect(discountedTotal(20_000)).toBe(18_000);
  expect(discountedTotal(10_005)).toBe(9_005);
});
