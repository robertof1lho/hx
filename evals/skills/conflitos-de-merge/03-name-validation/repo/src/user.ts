/** Normalizes a user name before it is stored. */
export function normalizeName(raw: string): string {
  return raw.toLowerCase();
}
