import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { lintWiki } from "../../src/wiki/lint.ts";
import { LOG_HEADER } from "../../src/wiki/log.ts";
import {
  ADR_1,
  type Fixture,
  NOW,
  SPEC_1,
  healthy,
  makeFixture,
  rules,
  syncIndex,
} from "./fixture.ts";

function sha(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

describe("wiki/lint", () => {
  let fx: Fixture;
  beforeEach(() => {
    fx = makeFixture();
  });
  afterEach(() => fx.cleanup());

  it("wiki saudável não produz achados", () => {
    healthy(fx);
    expect(lintWiki({ root: fx.root, now: NOW })).toEqual([]);
  });

  it("sem pasta docs/ é um erro único", () => {
    expect(rules(lintWiki({ root: fx.root, now: NOW }))).toEqual(["error:wiki-ausente"]);
  });

  it("cabeçalho incompleto em ADR/SPEC", () => {
    healthy(fx);
    fx.write("docs/adr/ADR-0002-x.md", "# ADR-0002: X\n\n## Contexto\nSem status.\n");
    syncIndex(fx);
    const found = lintWiki({ root: fx.root, now: NOW });
    expect(found.filter((f) => f.rule === "cabecalho-ausente").map((f) => f.message)).toEqual([
      "faltam no cabeçalho: Status, Date",
    ]);
  });

  it("H1 que não começa pelo ID do arquivo", () => {
    healthy(fx);
    fx.write("docs/adr/ADR-0003-y.md", ADR_1.replace("ADR-0001", "ADR-0009"));
    syncIndex(fx);
    expect(rules(lintWiki({ root: fx.root, now: NOW }))).toContain("error:id-divergente");
  });

  it("ID duplicado entre dois arquivos", () => {
    healthy(fx);
    fx.write("docs/adr/ADR-0001-outro.md", ADR_1);
    syncIndex(fx);
    expect(rules(lintWiki({ root: fx.root, now: NOW }))).toContain("error:id-duplicado");
  });

  it("referência de cabeçalho a ID inexistente é erro; no corpo é aviso", () => {
    healthy(fx);
    fx.write(
      "docs/spec/SPEC-0002-z.md",
      "# SPEC-0002 — Z\n\n- **Status:** proposta\n- **Data:** 2026-10-01\n- **Depende de:** ADR-0099\n\n## P\nVeja ADR-0098 e SPEC-0001.\n",
    );
    syncIndex(fx);
    const found = lintWiki({ root: fx.root, now: NOW });
    expect(found.find((f) => f.rule === "ref-quebrada")?.message).toContain("ADR-0099");
    expect(found.find((f) => f.rule === "ref-corpo")?.message).toContain("ADR-0098");
  });

  it("ignora IDs dentro de blocos de código cercado", () => {
    healthy(fx);
    fx.write(
      "docs/spec/SPEC-0002-z.md",
      "# SPEC-0002 — Z\n\n- **Status:** proposta\n- **Data:** 2026-10-01\n\n## P\nVeja SPEC-0001.\n\n```\nADR-0099\n```\n",
    );
    syncIndex(fx);
    const found = lintWiki({ root: fx.root, now: NOW }).filter((f) => f.rule !== "orfa");
    expect(found).toEqual([]);
  });

  it("link relativo para arquivo inexistente", () => {
    healthy(fx);
    fx.write(
      "docs/adr/ADR-0001-um-loop.md",
      `${ADR_1}\nVeja [spec](../spec/SPEC-0001-fiacao.md) e [nada](../nada.md) e [web](https://x.y).\n`,
    );
    syncIndex(fx);
    const found = lintWiki({ root: fx.root, now: NOW }).filter((f) => f.rule === "link-quebrado");
    expect(found.map((f) => f.message)).toEqual(["link para '../nada.md' não existe"]);
  });

  it("supersede sem o alvo marcado como substituído", () => {
    healthy(fx);
    fx.write(
      "docs/adr/ADR-0002-novo.md",
      "# ADR-0002: Novo\n\n- **Status:** aceito\n- **Data:** 2026-10-01\n- **Supersede:** ADR-0001\n\n## Contexto\nx\n",
    );
    syncIndex(fx);
    expect(rules(lintWiki({ root: fx.root, now: NOW }))).toContain("warning:supersessao");
  });

  it("proposta parada há mais de 60 dias", () => {
    healthy(fx);
    fx.write("docs/spec/SPEC-0001-fiacao.md", SPEC_1.replace("2026-09-01", "2026-07-01"));
    syncIndex(fx);
    expect(rules(lintWiki({ root: fx.root, now: NOW }))).toContain("warning:proposta-parada");
  });

  it("caminho de código citado que não existe é aviso", () => {
    healthy(fx);
    fx.write("src/real.ts", "export {};\n");
    fx.write(
      "docs/adr/ADR-0001-um-loop.md",
      `${ADR_1}\nVeja \`src/real.ts:10\`, \`src/some.ts\` e \`docs/adr/ADR-NNNN-x.md\`.\n`,
    );
    syncIndex(fx);
    const found = lintWiki({ root: fx.root, now: NOW }).filter(
      (f) => f.rule === "caminho-quebrado",
    );
    expect(found.map((f) => f.message)).toEqual(["caminho `src/some.ts` não existe"]);
  });

  it("ADR substituída não é checada por caminhos de código", () => {
    healthy(fx);
    fx.write(
      "docs/adr/ADR-0001-um-loop.md",
      `${ADR_1.replace("aceito", "substituído por SPEC-0001")}\nVeja \`src/morto.ts\`.\n`,
    );
    syncIndex(fx);
    expect(rules(lintWiki({ root: fx.root, now: NOW }))).toEqual([]);
  });

  it("índice ausente ou desatualizado", () => {
    healthy(fx);
    fx.write("docs/adr/ADR-0002-novo.md", ADR_1.replace("0001", "0002"));
    expect(rules(lintWiki({ root: fx.root, now: NOW }))).toContain("error:indice-desatualizado");
    fx.write("docs/index.md", "");
    expect(rules(lintWiki({ root: fx.root, now: NOW }))).toContain("error:indice-desatualizado");
  });

  it("log ausente ou com entrada malformada", () => {
    healthy(fx);
    fx.write("docs/log.md", `${LOG_HEADER}## [ontem] edit | ruim\n`);
    expect(rules(lintWiki({ root: fx.root, now: NOW }))).toContain("error:log-invalido");
  });

  describe("conceitos", () => {
    const concept = (extra = "") =>
      `---\ntitle: Loop\ntype: concept\nstatus: vigente\nupdated: 2026-10-01\nsummary: Resumo\nsources: docs/adr/ADR-0001-um-loop.md\nconfidence: high\n${extra}---\n\n# Loop\n\nVeja [ADR](../adr/ADR-0001-um-loop.md).\n`;

    it("conceito completo passa", () => {
      healthy(fx);
      fx.write("docs/concepts/loop.md", concept());
      fx.write(
        "docs/spec/SPEC-0001-fiacao.md",
        `${SPEC_1.replace("proposta", "implementada")}\nVeja [loop](../concepts/loop.md).\n`,
      );
      syncIndex(fx);
      expect(lintWiki({ root: fx.root, now: NOW })).toEqual([]);
    });

    it("frontmatter incompleto e confiança inválida", () => {
      healthy(fx);
      fx.write(
        "docs/concepts/loop.md",
        "---\ntitle: Loop\ntype: concept\nconfidence: alta\n---\n\n# Loop\n",
      );
      syncIndex(fx);
      const found = lintWiki({ root: fx.root, now: NOW });
      expect(found.find((f) => f.rule === "frontmatter-incompleto")?.message).toBe(
        "faltam no frontmatter: status, updated, summary, sources",
      );
      expect(rules(found)).toContain("error:confianca-invalida");
    });

    it("fonte declarada que não existe", () => {
      healthy(fx);
      fx.write("docs/concepts/loop.md", concept().replace("ADR-0001-um-loop", "ADR-0042-nada"));
      syncIndex(fx);
      expect(rules(lintWiki({ root: fx.root, now: NOW }))).toContain("error:fonte-ausente");
    });

    it("conceito parado há mais de 90 dias e página longa demais", () => {
      healthy(fx);
      const long = `${concept().replace("2026-10-01", "2026-05-01")}${"linha\n".repeat(210)}`;
      fx.write("docs/concepts/loop.md", long);
      syncIndex(fx);
      const r = rules(lintWiki({ root: fx.root, now: NOW }));
      expect(r).toContain("warning:conceito-parado");
      expect(r).toContain("warning:pagina-longa");
    });
  });

  describe("fontes brutas", () => {
    const body = "texto original\n";
    const raw = (hash: string) =>
      `---\nsource_url: https://x.y\ningested: 2026-10-01\nsha256: ${hash}\n---\n\n${body}`;

    it("hash confere", () => {
      healthy(fx);
      fx.write("docs/raw/a.md", raw(sha(body.trim())));
      fx.write("docs/adr/ADR-0001-um-loop.md", `${ADR_1}\nFonte: [a](../raw/a.md).\n`);
      syncIndex(fx);
      expect(lintWiki({ root: fx.root, now: NOW })).toEqual([]);
    });

    it("conteúdo alterado depois da ingestão é erro de deriva", () => {
      healthy(fx);
      fx.write("docs/raw/a.md", raw(sha("outro conteúdo")));
      fx.write("docs/adr/ADR-0001-um-loop.md", `${ADR_1}\nFonte: [a](../raw/a.md).\n`);
      syncIndex(fx);
      expect(rules(lintWiki({ root: fx.root, now: NOW }))).toEqual(["error:raw-alterado"]);
    });

    it("fonte que ninguém cita é órfã", () => {
      healthy(fx);
      fx.write("docs/raw/a.md", raw(sha(body.trim())));
      syncIndex(fx);
      expect(rules(lintWiki({ root: fx.root, now: NOW }))).toEqual(["warning:orfa"]);
    });
  });

  it("documento que ninguém referencia é órfão", () => {
    healthy(fx);
    fx.write("docs/adr/ADR-0002-solta.md", ADR_1.replace("0001", "0002"));
    syncIndex(fx);
    const orphan = lintWiki({ root: fx.root, now: NOW }).filter((f) => f.rule === "orfa");
    expect(orphan.map((f) => f.path)).toEqual(["docs/adr/ADR-0002-solta.md"]);
  });
});
