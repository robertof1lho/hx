import { expect, test } from "bun:test";
import { parseVerdict, reviewRequest } from "../../src/prompts/review.ts";

test("veredito: APPROVED/REJECTED e o legado APROVADO/REPROVADO", () => {
  expect(parseVerdict("APPROVED\nok")).toBe(true);
  expect(parseVerdict("REJECTED\nfalta teste")).toBe(false);
  expect(parseVerdict("APROVADO\nok")).toBe(true);
  expect(parseVerdict("REPROVADO\nruim")).toBe(false);
});

test("veredito: markdown em volta é limpo; sem token na 1ª linha é null", () => {
  expect(parseVerdict("**REJECTED**\nx")).toBe(false);
  expect(parseVerdict("# APPROVED\nx")).toBe(true);
  expect(parseVerdict("  `REPROVADO`  \nx")).toBe(false);
  expect(parseVerdict("Looks good\nAPPROVED")).toBe(null);
  expect(parseVerdict("")).toBe(null);
});

test("pedido ao revisor: tarefa em <task>, blocos extras e formato do veredito", () => {
  const text = reviewRequest("faça X", [
    undefined,
    "nota de impacto",
    "",
    "## Current repository diff",
  ]);
  expect(
    text.startsWith("<task>\nfaça X\n</task>\n\nnota de impacto\n\n## Current repository diff"),
  ).toBe(true);
  expect(text).toContain("the first line is exactly APPROVED or REJECTED");
  expect(text).toContain("Brazilian Portuguese");
});
