import type { Currency } from "./money.ts";

export interface Line {
  sku: string;
  priceCents: number;
  qty: number;
}

export interface Order {
  id: string;
  currency: Currency;
  lines: Line[];
}

/** What the customer pays, in cents. */
export function orderTotal(order: Order): number {
  return order.lines.reduce((sum, l) => sum + l.priceCents * l.qty, 0);
}
