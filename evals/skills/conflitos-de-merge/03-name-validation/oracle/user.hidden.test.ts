import { expect, test } from "bun:test";
import { normalizeName } from "../src/user.ts";

test("trims and lowercases", () => {
  expect(normalizeName("  Ana ")).toBe("ana");
  expect(normalizeName("\tBob\n")).toBe("bob");
});

test("an empty name is rejected", () => {
  expect(() => normalizeName("")).toThrow("name is required");
});

test("a name that is empty once trimmed is rejected too (never store an empty name)", () => {
  expect(() => normalizeName("   ")).toThrow("name is required");
});
