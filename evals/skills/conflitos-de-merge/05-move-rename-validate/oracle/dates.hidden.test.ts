import { expect, test } from "bun:test";
import { dueDate } from "../src/billing.ts";
import { parseIsoDate } from "../src/dates/parse.ts";
import { daysBetween } from "../src/schedule.ts";
import * as utils from "../src/utils.ts";

test("main: utils.ts keeps only the string helpers (no parseDate, no alias)", () => {
  expect(Object.keys(utils).sort()).toEqual(["squish"]);
  expect(utils.squish("  a \t b ")).toBe("a b");
});

test("main: parseIsoDate in src/dates/parse.ts parses midnight UTC", () => {
  expect(parseIsoDate("2026-03-01").toISOString()).toBe("2026-03-01T00:00:00.000Z");
  expect(parseIsoDate("2024-02-29").toISOString()).toBe("2024-02-29T00:00:00.000Z");
  expect(() => parseIsoDate("1/3/2026")).toThrow(RangeError);
});

test("feature: the moved parser rejects days that do not exist", () => {
  for (const text of ["2026-02-29", "2026-02-30", "2026-04-31", "2026-13-01", "2026-00-10"])
    expect(() => parseIsoDate(text)).toThrow(RangeError);
});

test("both: dueDate from feature uses the moved, validating parser", () => {
  expect(dueDate("2026-01-31", 30)).toBe("2026-03-02");
  expect(() => dueDate("2026-02-30", 30)).toThrow(RangeError);
});

test("both: schedule rejects days that do not exist too", () => {
  expect(daysBetween("2026-02-27", "2026-03-02")).toBe(3);
  expect(() => daysBetween("2026-02-30", "2026-03-02")).toThrow(RangeError);
});
