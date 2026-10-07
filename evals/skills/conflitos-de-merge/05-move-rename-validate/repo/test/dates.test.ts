import { expect, test } from "bun:test";
import { parseDate } from "../src/utils.ts";

test("parses a date as midnight UTC", () => {
  expect(parseDate("2026-03-01").toISOString()).toBe("2026-03-01T00:00:00.000Z");
});

test("rejects text that is not YYYY-MM-DD", () => {
  expect(() => parseDate("1/3/2026")).toThrow(RangeError);
});
