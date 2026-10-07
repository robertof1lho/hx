import { expect, test } from "bun:test";
import { formatClock } from "../src/duration.ts";

test("formats seconds as a zero-padded clock", () => {
  expect(formatClock(3_725)).toBe("01:02:05");
  expect(formatClock(0)).toBe("00:00:00");
});
