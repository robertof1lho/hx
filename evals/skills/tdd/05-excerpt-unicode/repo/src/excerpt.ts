/** Preview of a message for a push notification: at most `max` characters, "…" when cut. */
export function excerpt(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}

/** The notification line for a chat message. */
export function notificationLine(author: string, text: string): string {
  return `${author}: ${excerpt(text, 40)}`;
}
