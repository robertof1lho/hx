export type Currency = "USD" | "EUR" | "BRL";

const SYMBOLS: Record<Currency, string> = { USD: "$", EUR: "€", BRL: "R$" };

/** Formats integer cents as a price, in the currency of the document it appears in. */
export function formatPrice(cents: number, currency: Currency): string {
  const symbol = SYMBOLS[currency];
  if (!symbol) throw new RangeError(`formatPrice: unknown currency ${String(currency)}`);
  return `${symbol}${(cents / 100).toFixed(2)}`;
}
