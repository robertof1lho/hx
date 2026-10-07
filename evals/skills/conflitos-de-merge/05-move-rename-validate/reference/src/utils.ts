/** Collapses runs of whitespace into one space and trims the ends. */
export function squish(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
