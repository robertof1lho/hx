// Teste de fumaça do esqueleto: garante que os portões (bun test, tsc) têm o que rodar.
import { expect, test } from "bun:test";

test("esqueleto: o runtime de testes funciona", () => {
  expect(1 + 1).toBe(2);
});
