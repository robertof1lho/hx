import { expect, test } from "bun:test";
import { postPath, slugify } from "../src/slug.ts";

test("runs of separators collapse to one dash", () => {
  expect(slugify("Hello,  World!")).toBe("hello-world");
  expect(slugify("a -- b")).toBe("a-b");
  expect(postPath("Hello,  World!")).toBe("/posts/hello-world");
});

test("no leading or trailing dash", () => {
  expect(slugify("  (Draft) Notes  ")).toBe("draft-notes");
});

test("correct titles keep their slug", () => {
  expect(slugify("Hello World")).toBe("hello-world");
  expect(slugify("already-a-slug")).toBe("already-a-slug");
  expect(slugify("Top 10 tips")).toBe("top-10-tips");
});
