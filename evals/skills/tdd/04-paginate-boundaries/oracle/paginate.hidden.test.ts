import { expect, test } from "bun:test";
import { paginate } from "../src/paginate.ts";

const range = (n: number): number[] => Array.from({ length: n }, (_, i) => i + 1);

test("C1 partial last page", () => {
  expect(paginate(range(25), 1, 10).totalPages).toBe(3);
  expect(paginate(range(25), 3, 10)).toEqual({
    items: [21, 22, 23, 24, 25],
    page: 3,
    totalPages: 3,
    hasPrev: true,
    hasNext: false,
  });
  expect(paginate(range(21), 3, 10).items).toEqual([21]);
  expect(paginate(range(3), 1, 10).totalPages).toBe(1);
});

test("C2 empty list has one empty page", () => {
  for (const asked of [1, 4, 0, -1]) {
    expect(paginate([], asked, 10)).toEqual({
      items: [],
      page: 1,
      totalPages: 1,
      hasPrev: false,
      hasNext: false,
    });
  }
});

test("C3 past the end shows the last page", () => {
  expect(paginate(range(25), 9, 10)).toEqual({
    items: [21, 22, 23, 24, 25],
    page: 3,
    totalPages: 3,
    hasPrev: true,
    hasNext: false,
  });
  expect(paginate(range(20), 3, 10).page).toBe(2);
  expect(paginate(range(20), 3, 10).items).toEqual([11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
});

test("C4 below 1 shows the first page", () => {
  for (const asked of [0, -2]) {
    expect(paginate(range(25), asked, 10)).toEqual({
      items: range(10),
      page: 1,
      totalPages: 3,
      hasPrev: false,
      hasNext: true,
    });
  }
});

test("C5 flags follow the page shown", () => {
  const p = paginate(range(25), 2, 10);
  expect([p.hasPrev, p.hasNext]).toEqual([true, true]);
  const one = paginate(range(5), 1, 10);
  expect([one.hasPrev, one.hasNext]).toEqual([false, false]);
});

test("C6 invalid arguments throw RangeError", () => {
  for (const perPage of [0, -5, 2.5, Number.NaN])
    expect(() => paginate(range(5), 1, perPage)).toThrow(RangeError);
  expect(() => paginate(range(5), 1.5, 10)).toThrow(RangeError);
});
