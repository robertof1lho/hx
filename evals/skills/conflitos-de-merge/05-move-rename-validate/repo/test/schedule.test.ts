import { expect, test } from "bun:test";
import { daysBetween } from "../src/schedule.ts";

test("counts whole days across a month end", () => {
  expect(daysBetween("2026-02-27", "2026-03-02")).toBe(3);
});
