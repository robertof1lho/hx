import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { lintWiki } from "../../src/wiki/lint.ts";
import { createDoc, ingestRaw, initWiki, nextNumber, slugify } from "../../src/wiki/scaffold.ts";
import { ADR_1, type Fixture, makeFixture } from "./fixture.ts";

const NOW = new Date("2026-10-03T12:00:00Z");

describe("wiki/scaffold", () => {
  let fx: Fixture;
  beforeEach(() => {
    fx = makeFixture();
  });
  afterEach(() => fx.cleanup());

  it("slugify tira acento e pontuação", () => {
    expect(slugify("Contrato de Design: Web (v2)!")).toBe("contrato-de-design-web-v2");
  });

  it("nextNumber continua a numeração e ignora arquivos fora do padrão", () => {
    fx.write("docs/adr/ADR-0001-a.md", ADR_1);
    fx.write("docs/adr/ADR-0007-b.md", ADR_1);
    fx.write("docs/adr/README.md", "x");
    expect(nextNumber(fx.root, "adr")).toBe("0008");
    expect(nextNumber(fx.root, "spec")).toBe("0001");
  });

  it("initWiki cria o esqueleto, é idempotente e não sobrescreve", () => {
    const first = initWiki(fx.root);
    expect(first.created).toContain("docs/WIKI.md");
    expect(first.created).toContain("docs/templates/SPEC.md");
    expect(first.created).toContain("docs/index.md");
    expect(first.created).toContain("docs/log.md");
    writeFileSync(join(fx.root, "docs/WIKI.md"), "meu esquema\n");
    const second = initWiki(fx.root);
    expect(second.created).toEqual([]);
    expect(second.skipped).toContain("docs/WIKI.md");
    expect(readFileSync(join(fx.root, "docs/WIKI.md"), "utf-8")).toBe("meu esquema\n");
  });

  it("wiki recém-inicializada passa no lint sem achados", () => {
    initWiki(fx.root);
    expect(lintWiki({ root: fx.root, now: NOW })).toEqual([]);
  });

  it("createDoc numera, preenche o template e registra no log", () => {
    initWiki(fx.root);
    const path = createDoc(fx.root, "spec", "Fluxo de specs: v1", NOW);
    expect(path).toBe("docs/spec/SPEC-0001-fluxo-de-specs-v1.md");
    const text = readFileSync(join(fx.root, path), "utf-8");
    expect(text.startsWith("# SPEC-0001 — Fluxo de specs: v1")).toBe(true);
    expect(text).toContain("- **Status:** proposed");
    expect(text).toContain("- **Date:** 2026-10-03");
    expect(text).not.toContain("{{");
    expect(readFileSync(join(fx.root, "docs/log.md"), "utf-8")).toContain(
      "## [2026-10-03] spec | created docs/spec/SPEC-0001-fluxo-de-specs-v1.md",
    );
  });

  it("createDoc usa o template do projeto quando existe", () => {
    initWiki(fx.root);
    fx.write(
      "docs/templates/ADR.md",
      "# ADR-{{NUMBER}}: {{TITLE}}\n\n- **Status:** proposta\n- **Data:** {{DATE}}\n\nMEU TEMPLATE\n",
    );
    const path = createDoc(fx.root, "adr", "Escolha", NOW);
    expect(readFileSync(join(fx.root, path), "utf-8")).toContain("MEU TEMPLATE");
  });

  it("createDoc de conceito grava frontmatter e fica reprovado no lint até ser preenchido", () => {
    initWiki(fx.root);
    createDoc(fx.root, "concept", "Perfis de agente", NOW);
    const rules = lintWiki({ root: fx.root, now: NOW }).map((f) => f.rule);
    expect(rules).toContain("frontmatter-incompleto");
  });

  it("createDoc recusa título vazio e sobrescrita", () => {
    initWiki(fx.root);
    expect(() => createDoc(fx.root, "adr", "  !!  ", NOW)).toThrow(/título/);
    createDoc(fx.root, "adr", "Mesma", NOW);
    fx.write("docs/adr/ADR-0001-mesma.md", "x");
    expect(nextNumber(fx.root, "adr")).toBe("0002");
  });

  describe("ingestRaw", () => {
    it("copia a fonte com hash, origem e data, e registra no log", () => {
      initWiki(fx.root);
      fx.write("entrada/artigo.md", "# Artigo\n\ncorpo original\n");
      const path = ingestRaw(
        fx.root,
        join(fx.root, "entrada/artigo.md"),
        { url: "https://x.y/a" },
        NOW,
      );
      expect(path).toBe("docs/raw/artigo.md");
      const text = readFileSync(join(fx.root, path), "utf-8");
      expect(text).toContain("source_url: https://x.y/a");
      expect(text).toContain("ingested: 2026-10-03");
      expect(text).toMatch(/sha256: [0-9a-f]{64}/);
      expect(readFileSync(join(fx.root, "docs/log.md"), "utf-8")).toContain(
        "ingest | docs/raw/artigo.md",
      );
    });

    it("a fonte ingerida passa no lint de deriva", () => {
      initWiki(fx.root);
      fx.write("entrada/artigo.md", "# Artigo\n\ncorpo\n");
      ingestRaw(fx.root, join(fx.root, "entrada/artigo.md"), {}, NOW);
      const rules = lintWiki({ root: fx.root, now: NOW }).map((f) => f.rule);
      expect(rules).not.toContain("raw-alterado");
      expect(rules).not.toContain("frontmatter-incompleto");
    });

    it("recusa sobrescrever uma fonte existente (imutabilidade)", () => {
      initWiki(fx.root);
      fx.write("entrada/a.md", "um\n");
      ingestRaw(fx.root, join(fx.root, "entrada/a.md"), {}, NOW);
      expect(() => ingestRaw(fx.root, join(fx.root, "entrada/a.md"), {}, NOW)).toThrow(/já existe/);
      expect(existsSync(join(fx.root, "docs/raw/a.md"))).toBe(true);
    });

    it("recusa arquivo binário", () => {
      initWiki(fx.root);
      writeFileSync(join(fx.root, "b.bin"), Buffer.from([0x50, 0x00, 0x01]));
      expect(() => ingestRaw(fx.root, join(fx.root, "b.bin"), {}, NOW)).toThrow(/texto/);
    });
  });
});
