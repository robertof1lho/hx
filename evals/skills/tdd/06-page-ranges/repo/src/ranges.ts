/** The label under the print preview. */
export function pageLabel(page: number, pageCount: number): string {
  return `Page ${page} of ${pageCount}`;
}

/**
 * The pages to print, from what the user typed in the "Pages" box of the print dialog
 * (e.g. "1-3, 5"), for a document of `pageCount` pages.
 */
export function parsePageRanges(spec: string, pageCount: number): number[] {
  throw new Error(`not implemented: parsePageRanges(${JSON.stringify(spec)}, ${pageCount})`);
}
