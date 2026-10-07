// SPEC-0016 L5: o índice lista a seção Features e o lint cobra o vínculo spec ↔ feature.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { loadDocs } from "../../src/wiki/docs.ts";
import { renderIndex } from "../../src/wiki/index-gen.ts";
import { lintWiki } from "../../src/wiki/lint.ts";
import { type Fixture, NOW, SPEC_1, healthy, makeFixture, syncIndex } from "./fixture.ts";

const FEATURE = `# Feature SPEC-0001 — Fiação

- **Spec:** [SPEC-0001](../spec/SPEC-0001-fiacao.md)
- **Status:** vigente
- **Data:** 2026-10-03

## Resumo

Liga o fio de ponta a ponta.
`;
const PATH = "docs/features/SPEC-0001-fiacao.md";
const LINKED = SPEC_1.replace("proposta", `implementada (feature: ${PATH}; commit abc1234)`);

describe("feature no índice e no lint (SPEC-0016 L5)", () => {
  let fx: Fixture;
  beforeEach(() => {
    fx = makeFixture();
    healthy(fx);
  });
  afterEach(() => fx.cleanup());

  const vinculo = () =>
    lintWiki({ root: fx.root, now: NOW }).filter((f) => f.rule === "feature-vinculo");

  it("índice: seção Features com o resumo da página; a feature não rouba o ID da spec", () => {
    fx.write(PATH, FEATURE);
    const docs = loadDocs(fx.root);
    const feature = docs.find((d) => d.path === PATH);
    expect(feature?.kind).toBe("feature");
    expect(feature?.id).toBeNull();
    const index = renderIndex(docs);
    expect(index).toContain("## Features");
    expect(index).toContain(
      "| [Feature SPEC-0001 — Fiação](features/SPEC-0001-fiacao.md) | Liga o fio de ponta a ponta. | vigente |",
    );
  });

  it("vínculo completo: sem achado, e a feature não é órfã", () => {
    fx.write(PATH, FEATURE);
    fx.write("docs/spec/SPEC-0001-fiacao.md", LINKED);
    syncIndex(fx);
    const findings = lintWiki({ root: fx.root, now: NOW });
    expect(findings.filter((f) => f.path === PATH)).toEqual([]);
    expect(findings.some((f) => f.rule === "id-duplicado")).toBe(false);
  });

  it("feature cuja spec não aponta para ela é cobrada", () => {
    fx.write(PATH, FEATURE);
    syncIndex(fx);
    expect(vinculo().map((f) => f.path)).toEqual([PATH]);
    expect(vinculo()[0]?.message).toContain("não aponta para esta página");
  });

  it("feature sem spec (ou sem citar a spec) é cobrada", () => {
    fx.write("docs/features/SPEC-0042-solta.md", FEATURE.replace(/SPEC-0001/g, "SPEC-0042"));
    fx.write(PATH, FEATURE.replace(/SPEC-0001/g, "spec um"));
    fx.write("docs/spec/SPEC-0001-fiacao.md", LINKED);
    syncIndex(fx);
    const messages = vinculo().map((f) => `${f.path}: ${f.message}`);
    expect(messages).toContain(
      "docs/features/SPEC-0042-solta.md: feature sem spec: a spec SPEC-0042 não existe",
    );
    expect(messages).toContain(`${PATH}: a feature não cita a spec SPEC-0001`);
  });

  it("o reverso: spec que aponta para feature inexistente é cobrada", () => {
    fx.write("docs/spec/SPEC-0001-fiacao.md", LINKED);
    syncIndex(fx);
    expect(vinculo()).toEqual([
      {
        rule: "feature-vinculo",
        severity: "warning",
        path: "docs/spec/SPEC-0001-fiacao.md",
        message: `o status aponta para a feature ${PATH}, que não existe`,
      },
    ]);
  });
});
