import { expect, test } from "bun:test";
import { formatPrice } from "../src/money.ts";

test("formats each currency with its symbol", () => {
  expect(formatPrice(1_234, "USD")).toBe("$12.34");
  expect(formatPrice(1_234, "EUR")).toBe("€12.34");
  expect(formatPrice(1_234, "BRL")).toBe("R$12.34");
});
