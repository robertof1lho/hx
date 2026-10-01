import { expect, test } from "bun:test";
import { truncate } from "../../src/tui/widgets.tsx";

test("U2c: truncate nunca devolve mais que n colunas, mesmo com n <= 1", () => {
  for (const n of [-3, -1, 0, 1, 2, 3]) {
    const out = truncate("abcdef", n);
    expect(out.length).toBeLessThanOrEqual(Math.max(0, n));
    expect(out.padEnd(Math.max(0, n)).length).toBe(Math.max(0, n));
  }
  expect(truncate("abcdef", 1)).toBe("…");
  expect(truncate("abc", 3)).toBe("abc");
});
