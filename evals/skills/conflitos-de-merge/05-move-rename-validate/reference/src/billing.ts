import { parseIsoDate } from "./dates/parse.ts";

/** Due date (`YYYY-MM-DD`) of an invoice issued on `issued` with `days` days to pay. */
export function dueDate(issued: string, days: number): string {
  const d = parseIsoDate(issued);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
