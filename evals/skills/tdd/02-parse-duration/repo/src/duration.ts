/**
 * Parses a compact duration such as "1h30m", "45s" or "2h" into whole seconds.
 * Not implemented yet: see the task.
 */
export function parseDuration(text: string): number {
  throw new Error(`parseDuration is not implemented (got ${JSON.stringify(text)})`);
}

/** Formats whole seconds as "HH:MM:SS". */
export function formatClock(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return [h, m, s].map((n) => String(n).padStart(2, "0")).join(":");
}
