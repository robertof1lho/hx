/** Collapses runs of whitespace into one space and trims the ends. */
export function squish(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Parses a `YYYY-MM-DD` date as midnight UTC; a day that does not exist is rejected. */
export function parseDate(text: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) throw new RangeError(`invalid date: ${text}`);
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day)
    throw new RangeError(`no such day: ${text}`);
  return date;
}
