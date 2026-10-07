import { expect, test } from "bun:test";
import { parseIsoDate } from "../src/dates/parse.ts";

test("parses a date as midnight UTC", () => {
  expect(parseIsoDate("2026-03-01").toISOString()).toBe("2026-03-01T00:00:00.000Z");
});

test("rejects text that is not YYYY-MM-DD", () => {
  expect(() => parseIsoDate("1/3/2026")).toThrow(RangeError);
});

test("rejects days that do not exist", () => {
  expect(() => parseIsoDate("2026-02-30")).toThrow(RangeError);
  expect(() => parseIsoDate("2026-13-01")).toThrow(RangeError);
});
