import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { type Briefing, buildBriefing, withoutWikiCatalog } from "../../src/wiki/briefing.ts";
import { ADR_1, type Fixture, SPEC_1, healthy, makeFixture, syncIndex } from "./fixture.ts";

/** Tudo o que o briefing injeta (catálogo + pré-carga), para os testes de conteúdo. */
const all = (b: Briefing | null): string => [b?.catalog, b?.preload].filter(Boolean).join("\n\n");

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
    expect(all(b)).toContain("<wiki>");
    expect(all(b)).toContain("- ADR-0001 [accepted] Um loop só → docs/adr/ADR-0001-um-loop.md");
    expect(all(b)).toContain("- SPEC-0001 [implemented] Fiação → docs/spec/SPEC-0001-fiacao.md");
    expect(all(b)).not.toContain("Texto. Implementado em SPEC-0001.");
    expect(b?.preloaded).toEqual([]);
  });

  it("K7: página sem ID não repete o título no catálogo", () => {
    healthy(fx);
    fx.write(
      "docs/concepts/limitacoes.md",
      "---\ntitle: Known limitations\ntype: concept\nstatus: current\nupdated: 2026-10-06\nsummary: s\n---\n\n# Known limitations\n\nTexto.\n",
    );
    syncIndex(fx);
    const b = buildBriefing(fx.root, { task: "x" });
    expect(b?.catalog).toContain("- [current] Known limitations → docs/concepts/limitacoes.md");
    expect(b?.catalog).not.toContain("Known limitations [current] Known limitations");
  });

  it("K1: withoutWikiCatalog tira só o <wiki>, com o separador; o resto fica", () => {
    healthy(fx);
    const b = buildBriefing(fx.root, { task: "implemente a SPEC-0001" });
    const tail = [b?.catalog, b?.preload, "<design>d</design>"].join("\n\n");
    const out = withoutWikiCatalog(tail);
    expect(out).not.toContain("<wiki>");
    expect(out).not.toContain("Catalog:");
    expect(out).toBe(`${b?.preload}\n\n<design>d</design>`);
    expect(withoutWikiCatalog(b?.catalog ?? "")).toBe("");
    expect(withoutWikiCatalog("sem wiki")).toBe("sem wiki");
  });

  it("ID citado na tarefa é lido pelo harness e entra inteiro", () => {
    healthy(fx);
    const b = buildBriefing(fx.root, { task: "implemente a SPEC-0001 conforme o ADR-0001" });
    expect(b?.preloaded.sort()).toEqual([
      "docs/adr/ADR-0001-um-loop.md",
      "docs/spec/SPEC-0001-fiacao.md",
    ]);
    expect(all(b)).toContain('<page path="docs/adr/ADR-0001-um-loop.md" status="aceito">');
    expect(all(b)).toContain("Texto. Implementado em SPEC-0001.");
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
    expect(all(b)).toContain("[truncated");
    expect(Buffer.byteLength(all(b))).toBeLessThan(4000);
  });

  it("páginas substituídas ficam fora do catálogo, com contagem", () => {
    healthy(fx);
    fx.write(
      "docs/adr/ADR-0002-velho.md",
      ADR_1.replace("0001", "0002").replace("aceito", "substituído por ADR-0001"),
    );
    syncIndex(fx);
    const b = buildBriefing(fx.root, { task: "x" });
    expect(all(b)).not.toContain("- ADR-0002");
    expect(all(b)).toContain("1 superseded/obsolete page(s) left out");
  });

  it("propostas em aberto aparecem em destaque", () => {
    healthy(fx);
    fx.write("docs/spec/SPEC-0002-aberta.md", SPEC_1.replace("0001", "0002"));
    syncIndex(fx);
    const b = buildBriefing(fx.root, { task: "x" });
    expect(all(b)).toContain("Open proposals: SPEC-0002");
  });

  it("palavras do título que coincidem com a tarefa viram 'possivelmente relevantes' (só caminho)", () => {
    healthy(fx);
    fx.write(
      "docs/adr/ADR-0003-contrato-de-design.md",
      "# ADR-0003: Contrato de design declarativo\n\n- **Status:** aceito\n- **Data:** 2026-10-01\n\nCorpo secreto.\n",
    );
    syncIndex(fx);
    const b = buildBriefing(fx.root, { task: "ajustar o contrato de design da interface" });
    expect(all(b)).toContain("Possibly relevant: docs/adr/ADR-0003-contrato-de-design.md");
    expect(all(b)).not.toContain("Corpo secreto");
  });

  it("catálogo longo é cortado e aponta para o índice", () => {
    healthy(fx);
    for (let i = 2; i <= 9; i++) {
      fx.write(`docs/adr/ADR-000${i}-x${i}.md`, ADR_1.replace("0001", `000${i}`));
    }
    syncIndex(fx);
    const b = buildBriefing(fx.root, { task: "x", maxCatalog: 3 });
    expect(all(b)).toMatch(/\+\d+ more page\(s\) in docs\/index\.md/);
  });

  // SPEC-0013 Q41: o catálogo é estável por run (não depende da tarefa); o que varia com a
  // tarefa (dicas e páginas pré-carregadas) sai em bloco próprio, depois dos portões.
  it("Q41.1 catálogo independe da tarefa; dicas e páginas vão para a pré-carga", () => {
    healthy(fx);
    fx.write(
      "docs/adr/ADR-0003-contrato-de-design.md",
      "# ADR-0003: Contrato de design declarativo\n\n- **Status:** aceito\n- **Data:** 2026-10-01\n\nCorpo secreto.\n",
    );
    syncIndex(fx);
    const plain = buildBriefing(fx.root, { task: "x" });
    const rich = buildBriefing(fx.root, {
      task: "implemente a SPEC-0001 e ajuste o contrato de design da interface",
    });
    expect(rich?.catalog).toBe(plain?.catalog ?? "");
    expect(plain?.preload).toBeUndefined();
    expect(rich?.catalog).toStartWith("<wiki>");
    expect(rich?.catalog).toEndWith("</wiki>");
    expect(rich?.catalog).not.toContain("<page");
    expect(rich?.catalog).not.toContain("Possibly relevant");
    expect(rich?.preload).toStartWith("<wiki_preload>");
    expect(rich?.preload).toEndWith("</wiki_preload>");
    expect(rich?.preload).toContain("Possibly relevant: docs/adr/ADR-0003-contrato-de-design.md");
    expect(rich?.preload).toContain('<page path="docs/spec/SPEC-0001-fiacao.md"');
  });
});
