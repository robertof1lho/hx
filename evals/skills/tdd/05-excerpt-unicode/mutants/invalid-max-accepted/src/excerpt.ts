/** Mutante: `max` inválido não lança RangeError (viola C6). */
export function excerpt(text: string, max: number): string {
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
