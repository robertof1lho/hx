// O evento `validation` leva um trecho curto da primeira falha (o card VALIDATE do observatório).
import { expect, test } from "bun:test";
import { ValidationReport, validationFailureFields } from "../../src/validation/gates.ts";

const gate = (name: string, passed: boolean, output = "", skipped = false) => ({
  name,
  passed,
  exitCode: passed ? 0 : 1,
  output,
  skipped,
});

test("as linhas com cara de falha da primeira falha, no máximo 3", () => {
  const out = [
    "bun test v1.4.2",
    "✓ a passa",
    "(fail) setup > grava a chave [3ms]",
    "error: expect(received).toBe(expected)",
    "Expected: 3",
    "Received: 2",
    "(fail) setup > menu [1ms]",
    " 41 pass",
    " 2 fail",
  ].join("\n");
  const r = new ValidationReport([
    gate("tipos", true),
    gate("testes", false, out),
    gate("lint", false, "lint error"),
  ]);
  expect(r.failureExcerpt()).toEqual({
    gate: "testes",
    excerpt: "error: expect(received).toBe(expected)\n(fail) setup > menu [1ms]\n2 fail",
  });
});

test("sem linha de falha: as últimas linhas; corta no limite", () => {
  const r = new ValidationReport([gate("build", false, "a\nb\nc\nd\n")]);
  expect(r.failureExcerpt()?.excerpt).toBe("b\nc\nd");
  const longo = new ValidationReport([gate("x", false, `error ${"z".repeat(500)}`)]);
  expect(longo.failureExcerpt(50)?.excerpt.length).toBe(50);
});

test("sem falha (ou só skip): nenhum campo a mais no evento", () => {
  expect(
    validationFailureFields(new ValidationReport([gate("t", true), gate("w", false, "", true)])),
  ).toEqual({});
  expect(validationFailureFields(new ValidationReport([gate("t", false, "fail x")]))).toEqual({
    firstFailure: { gate: "t", excerpt: "fail x" },
  });
});
