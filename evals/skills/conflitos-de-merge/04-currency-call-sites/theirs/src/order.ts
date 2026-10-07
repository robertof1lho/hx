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
  /** Taken off the sum of the lines. */
  discountCents?: number;
}

/** What the customer pays, in cents. */
export function orderTotal(order: Order): number {
  const sum = order.lines.reduce((s, l) => s + l.priceCents * l.qty, 0);
  return sum - (order.discountCents ?? 0);
}
