import { expect, test } from "bun:test";
import { normalizeName } from "../src/user.ts";

test("lowercases names", () => {
  expect(normalizeName("Ana")).toBe("ana");
});

test("rejects an empty name", () => {
  expect(() => normalizeName("")).toThrow("name is required");
});

test("trims surrounding whitespace", () => {
  expect(normalizeName("  Bob\t")).toBe("bob");
});
