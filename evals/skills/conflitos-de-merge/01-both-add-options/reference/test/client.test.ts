import { expect, test } from "bun:test";
import { defaultOptions } from "../src/client.ts";

test("keeps the base url", () => {
  expect(defaultOptions("https://api.example.com").baseUrl).toBe("https://api.example.com");
});

test("times out after 5 seconds by default", () => {
  expect(defaultOptions("https://api.example.com").timeoutMs).toBe(5_000);
});

test("retries failed requests 3 times by default", () => {
  expect(defaultOptions("https://api.example.com").retries).toBe(3);
});
