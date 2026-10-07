import { formatPrice } from "./money.ts";
import { type Order, orderTotal } from "./order.ts";

/** The lines of the invoice PDF. */
export function invoiceLines(order: Order): string[] {
  const lines = order.lines.map((l) => `${l.sku} x${l.qty}  ${formatPrice(l.priceCents * l.qty)}`);
  if (order.discountCents) lines.push(`Discount  -${formatPrice(order.discountCents)}`);
  lines.push(`Total  ${formatPrice(orderTotal(order))}`);
  return lines;
}
