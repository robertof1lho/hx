export interface Item {
  priceCents: number;
  qty: number;
}

/** Total of the cart in cents. */
export function calcTotal(items: Item[]): number {
  return items.reduce((sum, i) => sum + i.priceCents * i.qty, 0);
}
