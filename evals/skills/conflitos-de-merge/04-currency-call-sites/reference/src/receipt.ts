import { formatPrice } from "./money.ts";
import { type Order, orderTotal } from "./order.ts";

/** The one-line receipt printed by the store terminal. */
export function receiptLine(order: Order): string {
  const items = order.lines.reduce((n, l) => n + l.qty, 0);
  return `Order ${order.id}: ${items} items, total ${formatPrice(orderTotal(order), order.currency)}`;
}
