import { expect, test } from "bun:test";
import { defaultOptions } from "../src/client.ts";

test("defaults carry both the timeout and the retries", () => {
  expect(defaultOptions("https://api.example.com")).toEqual({
    baseUrl: "https://api.example.com",
    timeoutMs: 5_000,
    retries: 3,
  });
});
