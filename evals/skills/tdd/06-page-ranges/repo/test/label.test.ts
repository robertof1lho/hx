import { expect, test } from "bun:test";
import { pageLabel } from "../src/ranges.ts";

test("labels the page of the preview", () => {
  expect(pageLabel(3, 10)).toBe("Page 3 of 10");
});
