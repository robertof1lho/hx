import { expect, test } from "bun:test";
import { squish } from "../src/utils.ts";

test("squish collapses whitespace", () => {
  expect(squish("  a \t b\n c ")).toBe("a b c");
});
