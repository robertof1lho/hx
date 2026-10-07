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
