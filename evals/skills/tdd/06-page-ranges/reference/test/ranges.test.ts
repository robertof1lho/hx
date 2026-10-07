import { expect, test } from "bun:test";
import { parsePageRanges } from "../src/ranges.ts";

test("reads single pages and closed ranges", () => {
  expect(parsePageRanges("1-3,5", 10)).toEqual([1, 2, 3, 5]);
  expect(parsePageRanges("7", 10)).toEqual([7]);
});

test("ignores whitespace around numbers, dashes and commas", () => {
  expect(parsePageRanges(" 2 , 4 - 5 ", 10)).toEqual([2, 4, 5]);
});

test("returns pages ascending without duplicates", () => {
  expect(parsePageRanges("5,1-3,2", 10)).toEqual([1, 2, 3, 5]);
});

test("open-ended ranges run to the last or from the first page", () => {
  expect(parsePageRanges("8-", 10)).toEqual([8, 9, 10]);
  expect(parsePageRanges("-3", 10)).toEqual([1, 2, 3]);
});

test("rejects a reversed range", () => {
  expect(() => parsePageRanges("5-3", 10)).toThrow(RangeError);
});

test("rejects pages outside the document", () => {
  for (const spec of ["0", "11", "9-12"]) expect(() => parsePageRanges(spec, 10)).toThrow(RangeError);
});

test("rejects malformed specs", () => {
  for (const spec of ["", "1,,2", "a", "1-2-3", "1.5", "-"])
    expect(() => parsePageRanges(spec, 10)).toThrow(RangeError);
});
