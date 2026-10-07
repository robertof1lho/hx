import { expect, test } from "bun:test";
import { invoiceLines } from "../src/invoice.ts";
import type { Order } from "../src/order.ts";

const order: Order = {
  id: "A1",
  currency: "USD",
  lines: [
    { sku: "mug", priceCents: 1_250, qty: 2 },
    { sku: "tea", priceCents: 499, qty: 1 },
  ],
};

test("lists every line and the total", () => {
  expect(invoiceLines(order)).toEqual(["mug x2  $25.00", "tea x1  $4.99", "Total  $29.99"]);
});

test("prices a euro order in euros", () => {
  expect(invoiceLines({ ...order, currency: "EUR" })).toEqual([
    "mug x2  €25.00",
    "tea x1  €4.99",
    "Total  €29.99",
  ]);
});

test("shows the discount and takes it off the total", () => {
  expect(invoiceLines({ ...order, discountCents: 500 })).toEqual([
    "mug x2  $25.00",
    "tea x1  $4.99",
    "Discount  -$5.00",
    "Total  $24.99",
  ]);
});
