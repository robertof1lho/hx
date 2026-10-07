import { expect, test } from "bun:test";
import { dueDate } from "../src/billing.ts";

test("due date counts calendar days", () => {
  expect(dueDate("2026-01-31", 30)).toBe("2026-03-02");
});
