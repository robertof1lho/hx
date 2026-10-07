import { type Item, calcTotal } from "./cart.ts";

/** The line shown on the checkout page. */
export function checkoutSummary(items: Item[]): string {
  return `Total: ${(calcTotal(items) / 100).toFixed(2)}`;
}
