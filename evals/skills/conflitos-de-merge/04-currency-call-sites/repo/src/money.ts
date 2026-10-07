export type Currency = "USD" | "EUR" | "BRL";

/** Formats integer cents as a price in documents shown to customers. */
export function formatPrice(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}
