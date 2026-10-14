import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkWikiGate, refreshIndex, startWikiRun } from "../../src/wiki/gate.ts";
import { ADR_1, type Fixture, NOW, SPEC_1, healthy, makeFixture, syncIndex } from "./fixture.ts";

describe("wiki/gate", () => {
  let fx: Fixture;
  beforeEach(() => {
    fx = makeFixture();
  });
  afterEach(() => fx.cleanup());

  it("sem wiki (sem índice) não há run de wiki", () => {
    expect(startWikiRun(fx.root, null)).toBeNull();
  });

  it("nada mudou: passa, mesmo com avisos que já existiam", () => {
    healthy(fx);
    fx.write("docs/adr/ADR-0002-solta.md", ADR_1.replace("0001", "0002")); // órfã desde o início
    syncIndex(fx);
    const run = startWikiRun(fx.root, null);
    expect(run?.baseline.length).toBeGreaterThan(0);
    const out = checkWikiGate(fx.root, run ?? { baseline: [], spec: null }, NOW);
    expect(out.passed).toBe(true);
    expect(out.introduced).toEqual([]);
  });

  it("falha só pelo que a run introduziu e diz como corrigir", () => {
    healthy(fx);
    fx.write("docs/adr/ADR-0002-solta.md", ADR_1.replace("0001", "0002"));
    syncIndex(fx);
    const run = startWikiRun(fx.root, null);
    fx.write("src/alvo.ts", "export {};\n");
    fx.write("docs/adr/ADR-0001-um-loop.md", `${ADR_1}\nVeja \`src/sumiu.ts\` e [x](nada.md).\n`);
    const out = checkWikiGate(fx.root, run ?? { baseline: [], spec: null }, NOW);
    expect(out.passed).toBe(false);
    expect(out.introduced.map((f) => f.rule).sort()).toEqual(["caminho-quebrado", "link-quebrado"]);
    expect(out.output).toContain("caminho-quebrado");
    expect(out.output).toContain("src/sumiu.ts");
    expect(out.output).toContain("Corrija");
    expect(out.output).not.toContain("ADR-0002-solta"); // órfã antiga não é culpa desta run
  });

  it("regenera o índice sozinho: página nova sem `hx wiki index` não reprova", () => {
    healthy(fx);
    const run = startWikiRun(fx.root, null);
    fx.write(
      "docs/spec/SPEC-0002-nova.md",
      "# SPEC-0002 — Nova\n\n- **Status:** proposta\n- **Data:** 2026-10-01\n- **Depende de:** ADR-0001\n\n## P\nVeja SPEC-0001.\n",
    );
    fx.write("docs/adr/ADR-0001-um-loop.md", `${ADR_1}\nVeja SPEC-0002.\n`);
    const out = checkWikiGate(fx.root, run ?? { baseline: [], spec: null }, NOW);
    expect(out.passed).toBe(true);
    expect(readFileSync(join(fx.root, "docs/index.md"), "utf-8")).toContain("SPEC-0002");
  });

  it("refreshIndex só reescreve quando o conteúdo muda", () => {
    healthy(fx);
    expect(refreshIndex(fx.root)).toBe(false);
    fx.write("docs/adr/ADR-0002-x.md", ADR_1.replace("0001", "0002"));
    expect(refreshIndex(fx.root)).toBe(true);
    expect(refreshIndex(fx.root)).toBe(false);
  });

  describe("fechamento de spec alvo", () => {
    const withSpec = (status: string): void => {
      healthy(fx);
      fx.write("docs/spec/SPEC-0001-fiacao.md", SPEC_1.replace("proposta", status));
      syncIndex(fx);
    };

    it("spec ainda 'proposta' reprova com instrução objetiva", () => {
      withSpec("proposta");
      const run = startWikiRun(fx.root, "SPEC-0001");
      const out = checkWikiGate(fx.root, run ?? { baseline: [], spec: "SPEC-0001" }, NOW);
      expect(out.passed).toBe(false);
      expect(out.output).toContain("SPEC-0001");
      expect(out.output).toContain("`implemented`");
      expect(out.output).toContain("`partial`");
    });

    it.each(["implementada", "parcial", "aceito"])("status '%s' fecha a spec", (status) => {
      withSpec("proposta");
      const run = startWikiRun(fx.root, "SPEC-0001");
      fx.write("docs/spec/SPEC-0001-fiacao.md", SPEC_1.replace("proposta", status));
      const out = checkWikiGate(fx.root, run ?? { baseline: [], spec: "SPEC-0001" }, NOW);
      expect(out.passed).toBe(true);
    });

    it("spec que não existe reprova", () => {
      healthy(fx);
      const out = checkWikiGate(fx.root, { baseline: [], spec: "SPEC-0099" }, NOW);
      expect(out.passed).toBe(false);
      expect(out.output).toContain("SPEC-0099");
      expect(out.output).toContain("não existe");
    });
  });
});
