import { expect, test } from "bun:test";
import { confirmationSubject } from "../src/email.ts";
import type { Order } from "../src/order.ts";
import { receiptLine } from "../src/receipt.ts";

const order: Order = {
  id: "B7",
  currency: "USD",
  lines: [
    { sku: "pen", priceCents: 150, qty: 3 },
    { sku: "pad", priceCents: 800, qty: 1 },
  ],
  discountCents: 50,
};

test("receipt counts the items and shows the total", () => {
  expect(receiptLine(order)).toBe("Order B7: 4 items, total $12.00");
});

test("confirmation subject names the order and its total", () => {
  expect(confirmationSubject(order)).toBe("Your order B7 ($12.00) is confirmed");
});
