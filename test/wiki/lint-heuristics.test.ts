// Falsos positivos descobertos ao rodar o lint sobre a documentação real do hx.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { lintWiki } from "../../src/wiki/lint.ts";
import { ADR_1, type Fixture, NOW, healthy, makeFixture, rules, syncIndex } from "./fixture.ts";

describe("wiki/lint — heurísticas", () => {
  let fx: Fixture;
  beforeEach(() => {
    fx = makeFixture();
  });
  afterEach(() => fx.cleanup());

  it("README e ROADMAP dentro das pastas de ADR/SPEC/pesquisa não são cobrados como documentos de ID", () => {
    healthy(fx);
    fx.write("docs/research/README.md", "# Pesquisas\n\nÍndice manual.\n");
    fx.write("docs/spec/ROADMAP-x.md", "# Roadmap\n");
    syncIndex(fx);
    const found = lintWiki({ root: fx.root, now: NOW });
    expect(found.filter((f) => f.rule === "cabecalho-ausente")).toEqual([]);
    expect(found.filter((f) => f.rule === "orfa")).toEqual([]);
  });

  it("proposta pode citar arquivos que ainda serão criados", () => {
    healthy(fx);
    fx.write(
      "docs/spec/SPEC-0002-futuro.md",
      "# SPEC-0002 — Futuro\n\n- **Status:** proposta\n- **Data:** 2026-10-01\n\n## P\nCria `src/novo.ts`. Ver SPEC-0001.\n",
    );
    fx.write("docs/adr/ADR-0001-um-loop.md", `${ADR_1}\nVeja SPEC-0002.\n`);
    syncIndex(fx);
    expect(lintWiki({ root: fx.root, now: NOW })).toEqual([]);
  });

  it("supersede repetido no mesmo cabeçalho gera um aviso só", () => {
    healthy(fx);
    fx.write(
      "docs/adr/ADR-0002-novo.md",
      "# ADR-0002: Novo\n\n- **Status:** aceito\n- **Data:** 2026-10-01\n- **Supersede:** a decisão do ADR-0001 de que X\n  (ADR-0001 segue valendo no resto)\n\n## Contexto\nSPEC-0001.\n",
    );
    syncIndex(fx);
    const found = lintWiki({ root: fx.root, now: NOW }).filter((f) => f.rule === "supersessao");
    expect(found).toHaveLength(1);
  });

  it("exceção explícita: <!-- wiki-lint-ignore: regra --> silencia só aquela regra naquela página", () => {
    healthy(fx);
    fx.write(
      "docs/adr/ADR-0001-um-loop.md",
      `${ADR_1}\nOpcional: \`.ai/design.md\` e \`src/morto.ts\`.\n<!-- wiki-lint-ignore: caminho-quebrado -->\n`,
    );
    syncIndex(fx);
    expect(lintWiki({ root: fx.root, now: NOW })).toEqual([]);
    fx.write(
      "docs/adr/ADR-0001-um-loop.md",
      `${ADR_1}\n<!-- wiki-lint-ignore: orfa -->\nVeja [x](nada.md).\n`,
    );
    syncIndex(fx);
    expect(rules(lintWiki({ root: fx.root, now: NOW }))).toContain("error:link-quebrado");
  });
});
