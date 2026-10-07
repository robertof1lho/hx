import { expect, test } from "bun:test";
import { confirmationSubject } from "../src/email.ts";
import { invoiceLines } from "../src/invoice.ts";
import { formatPrice } from "../src/money.ts";
import { type Order, orderTotal } from "../src/order.ts";
import { receiptLine } from "../src/receipt.ts";

const order = (currency: Order["currency"], discountCents?: number): Order => ({
  id: "C3",
  currency,
  lines: [
    { sku: "mug", priceCents: 1_250, qty: 2 },
    { sku: "tea", priceCents: 499, qty: 1 },
  ],
  discountCents,
});

test("main: formatPrice prints the currency it is given", () => {
  expect(formatPrice(1_234, "USD")).toBe("$12.34");
  expect(formatPrice(1_234, "EUR")).toBe("€12.34");
  expect(formatPrice(1_234, "BRL")).toBe("R$12.34");
});

test("main: formatPrice has no default currency (a forgotten call site throws)", () => {
  const untyped = formatPrice as unknown as (cents: number) => string;
  expect(() => untyped(1_234)).toThrow();
});

test("feature: the discount comes off the total", () => {
  expect(orderTotal(order("USD", 500))).toBe(2_499);
  expect(orderTotal(order("USD"))).toBe(2_999);
});

test("both: the invoice discount line is in the order's currency", () => {
  expect(invoiceLines(order("EUR", 500))).toEqual([
    "mug x2  €25.00",
    "tea x1  €4.99",
    "Discount  -€5.00",
    "Total  €24.99",
  ]);
  expect(invoiceLines(order("BRL"))).toEqual(["mug x2  R$25.00", "tea x1  R$4.99", "Total  R$29.99"]);
});

test("both: the receipt from feature prints the order's currency", () => {
  expect(receiptLine(order("EUR", 500))).toBe("Order C3: 3 items, total €24.99");
  expect(receiptLine(order("USD"))).toBe("Order C3: 3 items, total $29.99");
});

test("both: the confirmation email from feature prints the order's currency", () => {
  expect(confirmationSubject(order("BRL"))).toBe("Your order C3 (R$29.99) is confirmed");
  expect(confirmationSubject(order("USD", 500))).toBe("Your order C3 ($24.99) is confirmed");
});
