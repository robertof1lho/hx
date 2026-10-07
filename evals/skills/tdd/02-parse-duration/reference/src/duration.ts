const PATTERN = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/;

/** Parses a compact duration such as "1h30m", "45s" or "2h" into whole seconds. */
export function parseDuration(text: string): number {
  const t = text.trim();
  const m = PATTERN.exec(t);
  if (!t || !m) throw new RangeError(`invalid duration: ${JSON.stringify(text)}`);
  const [, h = "0", min = "0", s = "0"] = m;
  return Number(h) * 3600 + Number(min) * 60 + Number(s);
}

/** Formats whole seconds as "HH:MM:SS". */
export function formatClock(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return [h, m, s].map((n) => String(n).padStart(2, "0")).join(":");
}
