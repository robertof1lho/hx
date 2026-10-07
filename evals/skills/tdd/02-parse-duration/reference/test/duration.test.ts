import { expect, test } from "bun:test";
import { parseDuration } from "../src/duration.ts";

test("combines hours, minutes and seconds", () => {
  expect(parseDuration("1h30m")).toBe(5_400);
  expect(parseDuration("45s")).toBe(45);
  expect(parseDuration("2h")).toBe(7_200);
  expect(parseDuration("1h0m5s")).toBe(3_605);
});

test("ignores surrounding whitespace", () => {
  expect(parseDuration(" 10m ")).toBe(600);
});

test("rejects invalid input with RangeError", () => {
  for (const bad of ["", "5x", "h1", "30m1h", "1.5h"]) {
    expect(() => parseDuration(bad)).toThrow(RangeError);
  }
});
