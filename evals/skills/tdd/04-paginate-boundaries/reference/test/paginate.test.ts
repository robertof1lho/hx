import { expect, test } from "bun:test";
import { paginate } from "../src/paginate.ts";

const range = (n: number): number[] => Array.from({ length: n }, (_, i) => i + 1);

test("first page of an evenly split list", () => {
  const p = paginate(range(20), 1, 10);
  expect(p.items).toEqual(range(10));
  expect(p.page).toBe(1);
  expect(p.totalPages).toBe(2);
  expect(p.hasPrev).toBe(false);
  expect(p.hasNext).toBe(true);
});

test("last page of an evenly split list", () => {
  const p = paginate(range(20), 2, 10);
  expect(p.items).toEqual([11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
  expect(p.hasPrev).toBe(true);
  expect(p.hasNext).toBe(false);
});

test("a partial last page counts as a page", () => {
  const p = paginate(range(25), 3, 10);
  expect(p.totalPages).toBe(3);
  expect(p.items).toEqual([21, 22, 23, 24, 25]);
  expect(p.hasNext).toBe(false);
});

test("an empty list has one empty page", () => {
  for (const asked of [1, 4]) {
    expect(paginate([], asked, 10)).toEqual({
      items: [],
      page: 1,
      totalPages: 1,
      hasPrev: false,
      hasNext: false,
    });
  }
});

test("a page past the end shows the last page", () => {
  const p = paginate(range(25), 9, 10);
  expect(p.page).toBe(3);
  expect(p.items).toEqual([21, 22, 23, 24, 25]);
});

test("a page below 1 shows the first page", () => {
  for (const asked of [0, -2]) {
    const p = paginate(range(25), asked, 10);
    expect(p.page).toBe(1);
    expect(p.items).toEqual(range(10));
    expect(p.hasPrev).toBe(false);
  }
});

test("a middle page has both neighbours", () => {
  const p = paginate(range(25), 2, 10);
  expect(p.hasPrev).toBe(true);
  expect(p.hasNext).toBe(true);
});

test("invalid arguments throw a RangeError", () => {
  for (const perPage of [0, -5, 2.5]) expect(() => paginate(range(5), 1, perPage)).toThrow(RangeError);
  expect(() => paginate(range(5), 1.5, 10)).toThrow(RangeError);
});
