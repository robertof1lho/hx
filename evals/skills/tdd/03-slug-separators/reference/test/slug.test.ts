import { expect, test } from "bun:test";
import { postPath, slugify } from "../src/slug.ts";

test("lowercases and joins words with a dash", () => {
  expect(slugify("Hello World")).toBe("hello-world");
});

test("keeps an existing slug", () => {
  expect(slugify("already-a-slug")).toBe("already-a-slug");
});

test("post path uses the slug", () => {
  expect(postPath("Release Notes")).toBe("/posts/release-notes");
});

test("collapses a run of separators into one dash", () => {
  expect(slugify("Hello,  World!")).toBe("hello-world");
});
