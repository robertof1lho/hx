export interface Item {
  priceCents: number;
  qty: number;
}

/** Total of the cart in cents; lines with zero or negative quantity do not count. */
export function cartTotal(items: Item[]): number {
  return items.filter((i) => i.qty > 0).reduce((sum, i) => sum + i.priceCents * i.qty, 0);
}
