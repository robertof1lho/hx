import { expect, test } from "bun:test";
import { discountedTotal, orderTotal } from "../src/pricing.ts";

test("small orders are charged in full", () => {
  expect(discountedTotal(2_500)).toBe(2_500);
});

test("large orders get 10% off", () => {
  expect(discountedTotal(20_000)).toBe(18_000);
});

test("order total sums the lines before the discount", () => {
  expect(orderTotal([{ priceCents: 1_000, qty: 2 }])).toBe(2_000);
});

test("an order of exactly 100.00 gets the discount", () => {
  expect(discountedTotal(10_000)).toBe(9_000);
});
