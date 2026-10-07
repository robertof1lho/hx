import { expect, test } from "bun:test";
import { excerpt, notificationLine } from "../src/excerpt.ts";

test("short text is shown whole", () => {
  expect(excerpt("hi", 10)).toBe("hi");
});

test("long text is cut with an ellipsis", () => {
  expect(excerpt("abcdef", 5)).toBe("abcd…");
});

test("notification line names the author", () => {
  expect(notificationLine("ana", "lunch?")).toBe("ana: lunch?");
});
