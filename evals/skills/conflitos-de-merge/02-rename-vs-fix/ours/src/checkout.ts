import { type Item, cartTotal } from "./cart.ts";

/** The line shown on the checkout page. */
export function checkoutSummary(items: Item[]): string {
  return `Total: ${(cartTotal(items) / 100).toFixed(2)}`;
}
