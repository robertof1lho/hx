/** Mutante: o espaço antes do "…" fica (viola C4). */
export function excerpt(text: string, max: number): string {
  if (!Number.isInteger(max) || max < 1) throw new RangeError(`invalid max: ${max}`);
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  return `${chars.slice(0, max - 1).join("")}…`;
}

/** The notification line for a chat message. */
export function notificationLine(author: string, text: string): string {
  return `${author}: ${excerpt(text, 40)}`;
}
