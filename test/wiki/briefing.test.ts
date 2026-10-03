import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { buildBriefing } from "../../src/wiki/briefing.ts";
import { ADR_1, type Fixture, SPEC_1, healthy, makeFixture, syncIndex } from "./fixture.ts";

describe("wiki/briefing", () => {
  let fx: Fixture;
  beforeEach(() => {
    fx = makeFixture();
  });
  afterEach(() => fx.cleanup());

  it("sem wiki (sem docs/index.md) não injeta nada", () => {
    fx.write("docs/adr/ADR-0001-x.md", ADR_1);
    expect(buildBriefing(fx.root, { task: "qualquer coisa" })).toBeNull();
  });

  it("catálogo compacto: id, status, título e caminho; sem corpo", () => {
    healthy(fx);
    const b = buildBriefing(fx.root, { task: "ajustar o loop" });
    expect(b?.block).toContain("<wiki>");
    expect(b?.block).toContain("- ADR-0001 [aceito] Um loop só → docs/adr/ADR-0001-um-loop.md");
    expect(b?.block).toContain("- SPEC-0001 [implementada] Fiação → docs/spec/SPEC-0001-fiacao.md");
    expect(b?.block).not.toContain("Texto. Implementado em SPEC-0001.");
    expect(b?.preloaded).toEqual([]);
  });

  it("ID citado na tarefa é lido pelo harness e entra inteiro", () => {
    healthy(fx);
    const b = buildBriefing(fx.root, { task: "implemente a SPEC-0001 conforme o ADR-0001" });
    expect(b?.preloaded.sort()).toEqual([
      "docs/adr/ADR-0001-um-loop.md",
      "docs/spec/SPEC-0001-fiacao.md",
    ]);
    expect(b?.block).toContain('<pagina caminho="docs/adr/ADR-0001-um-loop.md" status="aceito">');
    expect(b?.block).toContain("Texto. Implementado em SPEC-0001.");
  });

  it("spec explícita entra mesmo sem aparecer no texto da tarefa", () => {
    healthy(fx);
    const b = buildBriefing(fx.root, { task: "faça o trabalho", spec: "SPEC-0001" });
    expect(b?.preloaded).toEqual(["docs/spec/SPEC-0001-fiacao.md"]);
  });

  it("respeita o teto de bytes e marca o truncamento", () => {
    healthy(fx);
    fx.write(
      "docs/spec/SPEC-0001-fiacao.md",
      `${SPEC_1.replace("proposta", "implementada")}\n${"conteúdo longo\n".repeat(500)}`,
    );
    syncIndex(fx);
    const b = buildBriefing(fx.root, { task: "SPEC-0001", maxPreloadBytes: 600 });
    expect(b?.block).toContain("[truncado");
    expect(Buffer.byteLength(b?.block ?? "")).toBeLessThan(4000);
  });

  it("páginas substituídas ficam fora do catálogo, com contagem", () => {
    healthy(fx);
    fx.write(
      "docs/adr/ADR-0002-velho.md",
      ADR_1.replace("0001", "0002").replace("aceito", "substituído por ADR-0001"),
    );
    syncIndex(fx);
    const b = buildBriefing(fx.root, { task: "x" });
    expect(b?.block).not.toContain("- ADR-0002");
    expect(b?.block).toContain("1 substituída(s)/obsoleta(s) omitida(s)");
  });

  it("propostas em aberto aparecem em destaque", () => {
    healthy(fx);
    fx.write("docs/spec/SPEC-0002-aberta.md", SPEC_1.replace("0001", "0002"));
    syncIndex(fx);
    const b = buildBriefing(fx.root, { task: "x" });
    expect(b?.block).toContain("Propostas em aberto: SPEC-0002");
  });

  it("palavras do título que coincidem com a tarefa viram 'possivelmente relevantes' (só caminho)", () => {
    healthy(fx);
    fx.write(
      "docs/adr/ADR-0003-contrato-de-design.md",
      "# ADR-0003: Contrato de design declarativo\n\n- **Status:** aceito\n- **Data:** 2026-10-01\n\nCorpo secreto.\n",
    );
    syncIndex(fx);
    const b = buildBriefing(fx.root, { task: "ajustar o contrato de design da interface" });
    expect(b?.block).toContain("Possivelmente relevantes: docs/adr/ADR-0003-contrato-de-design.md");
    expect(b?.block).not.toContain("Corpo secreto");
  });

  it("catálogo longo é cortado e aponta para o índice", () => {
    healthy(fx);
    for (let i = 2; i <= 9; i++) {
      fx.write(`docs/adr/ADR-000${i}-x${i}.md`, ADR_1.replace("0001", `000${i}`));
    }
    syncIndex(fx);
    const b = buildBriefing(fx.root, { task: "x", maxCatalog: 3 });
    expect(b?.block).toMatch(/\+\d+ página\(s\) em docs\/index\.md/);
  });
});
