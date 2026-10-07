import { expect, test } from "bun:test";
import { excerpt, notificationLine } from "../src/excerpt.ts";

const chars = (s: string): number => Array.from(s).length;

test("C1 never splits a character", () => {
  expect(excerpt("Great job 👍 see you", 12)).toBe("Great job 👍…");
  expect(excerpt("👍👍👍👍", 3)).toBe("👍👍…");
  expect(excerpt("café 🎉🎉 party", 7)).toBe("café 🎉…");
  for (const max of [1, 2, 3, 5, 8, 11, 12, 13]) {
    const out = excerpt("Great job 👍 see you 🎉", max);
    expect(out.isWellFormed()).toBe(true);
    expect(chars(out)).toBeLessThanOrEqual(max);
  }
});

test("C2 text that fits is unchanged", () => {
  expect(excerpt("👍👍👍", 3)).toBe("👍👍👍");
  expect(excerpt("abc", 3)).toBe("abc");
  expect(excerpt("ok 👍", 4)).toBe("ok 👍");
  expect(excerpt("hi", 10)).toBe("hi");
});

test("C3 a cut preview has exactly max characters", () => {
  expect(excerpt("abcdef", 5)).toBe("abcd…");
  expect(excerpt("abcdef", 1)).toBe("…");
  expect(excerpt("abcdef", 6)).toBe("abcdef");
});

test("C4 whitespace before the ellipsis is dropped", () => {
  expect(excerpt("Hello world", 7)).toBe("Hello…");
  expect(excerpt("a  \t b", 5)).toBe("a…");
});

test("C5 empty text stays empty", () => {
  expect(excerpt("", 5)).toBe("");
});

test("C6 invalid max throws RangeError", () => {
  for (const max of [0, -1, 2.5, Number.NaN]) expect(() => excerpt("abc", max)).toThrow(RangeError);
  expect(() => excerpt("", 0)).toThrow(RangeError);
});

test("notification line keeps working", () => {
  expect(notificationLine("ana", "lunch?")).toBe("ana: lunch?");
  expect(notificationLine("bo", "👍".repeat(41))).toBe(`bo: ${"👍".repeat(39)}…`);
});
