import { expect, test } from "bun:test";
import {
  isStrayFile,
  newFilesBlock,
  parseVerdict,
  reviewRequest,
} from "../../src/prompts/review.ts";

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

test("ADR-0031: passos do pedido não criam terceiro estado nem restringem a leitura que o perfil pede", () => {
  const text = reviewRequest("faça X", []);
  // só met / not met, como o contrato do revisor (atendido / não atendido)
  expect(text).not.toContain("broken");
  expect(text).toContain("met (file:line evidence) or not met");
  // a regra de leitura não pode proibir ler o teste que um critério manda verificar
  expect(text).not.toContain("only where the diff lacks");
  expect(text).toContain("no file:line evidence is not met");
  // contrato do veredito intacto
  expect(text).toContain(
    "Answer format: the first line is exactly APPROVED or REJECTED, with nothing else on it.",
  );
});

test("Q57.3: pedido ao revisor lista os arquivos novos e manda recusar os desnecessários", () => {
  const block = newFilesBlock(["src/a.ts", "test/scratch.test.ts"]);
  expect(block).toContain("## New untracked files");
  expect(block).toContain("- src/a.ts\n- test/scratch.test.ts");
  expect(block).toContain("the task does not need");
  expect(newFilesBlock([])).toBe("");
  expect(reviewRequest("x", [newFilesBlock(["a.log"])])).toContain("- a.log");
});

test("Q57.3: suspeita de arquivo de depuração por padrão de nome", () => {
  const suspeitos = [
    "test/scratch.test.ts",
    "scratch.ts",
    "tmp/x.json",
    "src/tmp-dump.json",
    "debug.ts",
    "test/debug_parse.test.ts",
    "out.log",
    "logs/run.LOG",
    "a/temp.txt",
    "x.tmp",
  ];
  const limpos = ["src/debugger.ts", "src/template.ts", "test/a.test.ts", "docs/scratchpad.md"];
  expect(suspeitos.filter(isStrayFile)).toEqual(suspeitos);
  expect(limpos.filter(isStrayFile)).toEqual([]);
});
