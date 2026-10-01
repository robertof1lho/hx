import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DESIGN_PATH,
  DESIGN_SECTIONS,
  MAX_DESIGN_BYTES,
  MAX_SUMMARY_CHARS,
  designCatalog,
  designContext,
  designReport,
  isApplicable,
  loadDesignContract,
  parseDesign,
  readAllowed,
  uiReviewChecklist,
} from "../../src/design/contract.ts";
import { validDesign } from "./fixture.ts";

const enc = (s: string) => new TextEncoder().encode(s);

test("F39: arquivo válido gera título, resumo e seções sem diagnósticos", () => {
  const c = parseDesign(enc(validDesign()));
  expect(c.path).toBe(DESIGN_PATH);
  expect(c.title).toBe("Planejador sóbrio");
  expect(c.diagnostics).toEqual([]);
  expect(c.sections.size).toBe(DESIGN_SECTIONS.length);
  expect(c.sections.get("Restrições")).toBe("- regra de Restrições");
  expect(c.summary).toBe("Planejador sóbrio — - sóbria, focada, clara");
  expect(isApplicable(c)).toBe(true);
});

test("F39: resumo limitado a 800 caracteres", () => {
  const text = validDesign().replace("- sóbria, focada, clara", "x".repeat(5000));
  const c = parseDesign(enc(text));
  expect(c.summary.length).toBe(MAX_SUMMARY_CHARS);
});

test("F39: cabeçalho desconhecido, duplicado, faltante e fora de ordem viram diagnósticos determinísticos", () => {
  const text =
    "# T\n\n## Direção visual\nx\n\n## Produto e público\ny\n\n## Inventado\nz\n\n## Produto e público\nw\n";
  const c = parseDesign(enc(text));
  const codes = c.diagnostics.map((d) => d.code);
  expect(codes).toContain("unknown_section");
  expect(codes).toContain("duplicate_section");
  expect(codes).toContain("out_of_order");
  expect(codes).toContain("missing_section");
  expect(parseDesign(enc(text)).diagnostics).toEqual(c.diagnostics);
  expect(isApplicable(c)).toBe(false);
});

test("F39: seção vazia exige 'Não aplicável'; H1 ausente é diagnóstico", () => {
  const text = validDesign()
    .replace("# Planejador sóbrio", "")
    .replace("- regra de Restrições", "");
  const c = parseDesign(enc(text));
  expect(c.diagnostics.map((d) => d.code)).toEqual(["missing_title", "empty_section"]);
  const ok = parseDesign(enc(validDesign().replace("- regra de Restrições", "Não aplicável")));
  expect(ok.diagnostics).toEqual([]);
});

test("F39: acima de 32 KiB e UTF-8 inválido são rejeitados sem corpo", () => {
  const big = parseDesign(enc(validDesign() + "a".repeat(MAX_DESIGN_BYTES)));
  expect(big.diagnostics.map((d) => d.code)).toEqual(["too_large"]);
  expect(big.sections.size).toBe(0);
  const bad = parseDesign(new Uint8Array([0x23, 0x20, 0xff, 0xfe]));
  expect(bad.diagnostics.map((d) => d.code)).toEqual(["invalid_utf8"]);
});

test("F38: ausente devolve null; diretório também", () => {
  const d = mkdtempSync(join(tmpdir(), "hx-design-"));
  expect(loadDesignContract(d)).toBeNull();
  mkdirSync(join(d, ".ai", "design.md"), { recursive: true });
  expect(loadDesignContract(d)).toBeNull();
});

test("F38: catálogo traz título/resumo/diagnósticos, nunca o corpo", () => {
  const d = mkdtempSync(join(tmpdir(), "hx-design-"));
  mkdirSync(join(d, ".ai"));
  writeFileSync(join(d, ".ai", "design.md"), validDesign());
  const c = loadDesignContract(d);
  if (!c) throw new Error("esperava contrato");
  const cat = designCatalog(c);
  expect(cat).toContain("Planejador sóbrio");
  expect(cat).toContain("sóbria, focada");
  expect(cat).not.toContain("regra de Restrições");
});

test("F41: contexto de UI traz o contrato inteiro", () => {
  const c = parseDesign(enc(validDesign()));
  const ctx = designContext(c);
  expect(ctx).toContain("<contrato_de_design");
  expect(ctx).toContain("regra de Restrições");
  expect(ctx).toContain("regra de Critérios de revisão");
});

test("F42: readAllowed segue a semântica de read_paths do Sandbox", () => {
  expect(readAllowed(undefined)).toBe(true);
  expect(readAllowed([".ai/**"])).toBe(true);
  expect(readAllowed([".ai/design.md"])).toBe(true);
  expect(readAllowed(["**"])).toBe(true);
  expect(readAllowed(["src/**"])).toBe(false);
  expect(readAllowed([])).toBe(false);
});

test("F43: checklist cobre restrições, estados, acessibilidade e tokens/layout", () => {
  const t = uiReviewChecklist();
  for (const s of [
    "Restrições",
    "Critérios de revisão",
    "estados",
    "foco",
    "contraste",
    "tokens",
  ]) {
    expect(t).toContain(s);
  }
});

test("F44: bloco de report com caminho, título, aplicado e diagnósticos", () => {
  const c = parseDesign(enc(validDesign()));
  expect(designReport(c, true)).toEqual({
    contractPath: ".ai/design.md",
    title: "Planejador sóbrio",
    applied: true,
    diagnostics: [],
  });
  expect(designReport(null, false)).toEqual({
    contractPath: ".ai/design.md",
    title: null,
    applied: false,
    diagnostics: [{ code: "absent", message: ".ai/design.md não existe" }],
  });
});
