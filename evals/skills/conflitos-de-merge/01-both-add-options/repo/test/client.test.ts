import { expect, test } from "bun:test";
import { defaultOptions } from "../src/client.ts";

test("keeps the base url", () => {
  expect(defaultOptions("https://api.example.com").baseUrl).toBe("https://api.example.com");
});
