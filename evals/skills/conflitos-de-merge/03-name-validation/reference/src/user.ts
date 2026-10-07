/** Normalizes a user name before it is stored: trimmed and lowercased; an empty name is rejected. */
export function normalizeName(raw: string): string {
  const name = raw.trim();
  if (name.length === 0) throw new Error("name is required");
  return name.toLowerCase();
}
