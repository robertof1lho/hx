/** Amounts are integer cents. */
export const DISCOUNT_THRESHOLD = 10_000;
export const DISCOUNT_RATE = 0.1;

/** Orders of 100.00 or more get 10% off, rounded to the nearest cent. */
export function discountedTotal(cents: number): number {
  if (cents >= DISCOUNT_THRESHOLD) return Math.round(cents * (1 - DISCOUNT_RATE));
  return cents;
}

/** Sum of line items (price in cents × quantity), with the order discount applied. */
export function orderTotal(lines: { priceCents: number; qty: number }[]): number {
  const gross = lines.reduce((sum, l) => sum + l.priceCents * l.qty, 0);
  return discountedTotal(gross);
}
