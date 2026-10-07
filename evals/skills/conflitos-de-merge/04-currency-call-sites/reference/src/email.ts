import { formatPrice } from "./money.ts";
import { type Order, orderTotal } from "./order.ts";

/** Subject line of the order confirmation email. */
export function confirmationSubject(order: Order): string {
  return `Your order ${order.id} (${formatPrice(orderTotal(order), order.currency)}) is confirmed`;
}
