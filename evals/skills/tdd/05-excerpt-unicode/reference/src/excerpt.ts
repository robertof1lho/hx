/** Preview of a message for a push notification: at most `max` characters, "…" when cut. */
export function excerpt(text: string, max: number): string {
  if (!Number.isInteger(max) || max < 1) throw new RangeError(`invalid max: ${max}`);
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  return `${chars
    .slice(0, max - 1)
    .join("")
    .trimEnd()}…`;
}

/** The notification line for a chat message. */
export function notificationLine(author: string, text: string): string {
  return `${author}: ${excerpt(text, 40)}`;
}
