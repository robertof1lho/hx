/** Collapses runs of whitespace into one space and trims the ends. */
export function squish(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Parses a `YYYY-MM-DD` date as midnight UTC. */
export function parseDate(text: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) throw new RangeError(`invalid date: ${text}`);
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}
