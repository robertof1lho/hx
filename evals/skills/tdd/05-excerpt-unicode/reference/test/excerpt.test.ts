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

test("a cut never splits an emoji", () => {
  expect(excerpt("Great job 👍 see you", 12)).toBe("Great job 👍…");
});

test("text that fits in characters is unchanged even when its UTF-16 length is larger", () => {
  expect(excerpt("👍👍👍", 3)).toBe("👍👍👍");
  expect(excerpt("abc", 3)).toBe("abc");
});

test("a cut preview has exactly max characters", () => {
  expect(excerpt("abcdef", 1)).toBe("…");
});

test("whitespace before the ellipsis is dropped", () => {
  expect(excerpt("Hello world", 7)).toBe("Hello…");
});

test("empty text stays empty", () => {
  expect(excerpt("", 5)).toBe("");
});

test("max below 1 or fractional throws a RangeError", () => {
  for (const max of [0, -1, 2.5]) expect(() => excerpt("abc", max)).toThrow(RangeError);
});
