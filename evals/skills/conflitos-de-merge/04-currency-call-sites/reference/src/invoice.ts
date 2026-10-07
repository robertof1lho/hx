import { formatPrice } from "./money.ts";
import { type Order, orderTotal } from "./order.ts";

/** The lines of the invoice PDF. */
export function invoiceLines(order: Order): string[] {
  const price = (cents: number) => formatPrice(cents, order.currency);
  const lines = order.lines.map((l) => `${l.sku} x${l.qty}  ${price(l.priceCents * l.qty)}`);
  if (order.discountCents) lines.push(`Discount  -${price(order.discountCents)}`);
  lines.push(`Total  ${price(orderTotal(order))}`);
  return lines;
}
