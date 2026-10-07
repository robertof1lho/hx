import { expect, test } from "bun:test";
import { normalizeName } from "../src/user.ts";

test("lowercases names", () => {
  expect(normalizeName("Ana")).toBe("ana");
});

test("trims surrounding whitespace", () => {
  expect(normalizeName("  Bob\t")).toBe("bob");
});
