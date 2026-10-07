/** The label under the print preview. */
export function pageLabel(page: number, pageCount: number): string {
  return `Page ${page} of ${pageCount}`;
}

/** Mutante: "N-" para uma página antes da última (viola C4). */
export function parsePageRanges(spec: string, pageCount: number): number[] {
  const pages = new Set<number>();
  for (const raw of spec.split(",")) {
    const token = raw.trim();
    const range = /^(\d*)\s*-\s*(\d*)$/.exec(token);
    let from: number;
    let to: number;
    if (/^\d+$/.test(token)) {
      from = Number(token);
      to = from;
    } else if (range && (range[1] || range[2])) {
      from = range[1] ? Number(range[1]) : 1;
      to = range[2] ? Number(range[2]) : pageCount - 1;
    } else {
      throw new RangeError(`invalid page range: "${raw}"`);
    }
    if (from < 1 || to > pageCount) throw new RangeError(`page out of range: "${token}"`);
    if (from > to) throw new RangeError(`reversed range: "${token}"`);
    for (let p = from; p <= to; p++) pages.add(p);
  }
  return [...pages].sort((a, b) => a - b);
}
