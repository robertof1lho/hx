/** Normalizes a user name before it is stored: trimmed and lowercased. */
export function normalizeName(raw: string): string {
  return raw.trim().toLowerCase();
}
