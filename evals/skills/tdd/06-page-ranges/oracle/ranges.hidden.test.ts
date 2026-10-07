import { expect, test } from "bun:test";
import { pageLabel, parsePageRanges } from "../src/ranges.ts";

test("C1 single pages and closed ranges", () => {
  expect(parsePageRanges("1-3,5", 10)).toEqual([1, 2, 3, 5]);
  expect(parsePageRanges("7", 10)).toEqual([7]);
  expect(parsePageRanges("10", 10)).toEqual([10]);
  expect(parsePageRanges("1-10", 10)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  expect(parsePageRanges("4-4", 10)).toEqual([4]);
});

test("C2 whitespace is ignored", () => {
  expect(parsePageRanges(" 2 , 4 - 5 ", 10)).toEqual([2, 4, 5]);
  expect(parsePageRanges("\t3\t", 10)).toEqual([3]);
});

test("C3 ascending without duplicates", () => {
  expect(parsePageRanges("5,1-3,2", 10)).toEqual([1, 2, 3, 5]);
  expect(parsePageRanges("9,1,9,1-2", 10)).toEqual([1, 2, 9]);
  expect(parsePageRanges("10,2", 10)).toEqual([2, 10]);
});

test("C4 open-ended ranges", () => {
  expect(parsePageRanges("8-", 10)).toEqual([8, 9, 10]);
  expect(parsePageRanges("-3", 10)).toEqual([1, 2, 3]);
  expect(parsePageRanges("10-", 10)).toEqual([10]);
  expect(parsePageRanges("3-", 4)).toEqual([3, 4]);
});

test("C5 reversed range throws RangeError", () => {
  expect(() => parsePageRanges("5-3", 10)).toThrow(RangeError);
});

test("C6 outside the document throws RangeError", () => {
  for (const spec of ["0", "11", "9-12", "0-2", "11-"])
    expect(() => parsePageRanges(spec, 10)).toThrow(RangeError);
});

test("C7 malformed spec throws RangeError", () => {
  for (const spec of ["", "  ", "1,,2", "a", "1-2-3", "1.5", "-", "1,", "2 3"])
    expect(() => parsePageRanges(spec, 10)).toThrow(RangeError);
});

test("pageLabel keeps working", () => {
  expect(pageLabel(3, 10)).toBe("Page 3 of 10");
});
