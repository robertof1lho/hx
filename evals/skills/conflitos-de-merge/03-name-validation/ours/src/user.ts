/** Normalizes a user name before it is stored; an empty name is rejected. */
export function normalizeName(raw: string): string {
  if (raw.length === 0) throw new Error("name is required");
  return raw.toLowerCase();
}
