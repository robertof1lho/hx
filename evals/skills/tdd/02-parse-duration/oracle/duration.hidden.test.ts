import { expect, test } from "bun:test";
import { formatClock, parseDuration } from "../src/duration.ts";

test("units combine in h, m, s order", () => {
  expect(parseDuration("1h30m")).toBe(5_400);
  expect(parseDuration("45s")).toBe(45);
  expect(parseDuration("2h")).toBe(7_200);
  expect(parseDuration("1h0m5s")).toBe(3_605);
});

test("surrounding whitespace is ignored", () => {
  expect(parseDuration(" 10m ")).toBe(600);
});

test("invalid input throws RangeError", () => {
  for (const bad of ["", "5x", "h1", "30m1h", "1.5h", "   "]) {
    expect(() => parseDuration(bad)).toThrow(RangeError);
  }
});

test("formatClock still works", () => {
  expect(formatClock(5_400)).toBe("01:30:00");
});
