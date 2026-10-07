import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadDocs } from "../../src/wiki/docs.ts";
import { renderIndex } from "../../src/wiki/index-gen.ts";
import { appendLog, parseLog, readLogTail } from "../../src/wiki/log.ts";
import { ADR_1, type Fixture, SPEC_1, makeFixture } from "./fixture.ts";

describe("wiki/log", () => {
  let fx: Fixture;
  beforeEach(() => {
    fx = makeFixture();
  });
  afterEach(() => fx.cleanup());

  it("cria o log com cabeçalho e acrescenta entradas na ordem", () => {
    const day = new Date("2026-10-03T12:00:00Z");
    appendLog(fx.root, "ingest", "docs/raw/a.md", day);
    appendLog(fx.root, "edit", "ADR-0001 revisado", day);
    const text = readFileSync(join(fx.root, "docs/log.md"), "utf-8");
    expect(text.startsWith("# Log da wiki")).toBe(true);
    const parsed = parseLog(text);
    expect(parsed.invalid).toEqual([]);
    expect(parsed.entries.map((e) => `${e.date} ${e.op} ${e.message}`)).toEqual([
      "2026-10-03 ingest docs/raw/a.md",
      "2026-10-03 edit ADR-0001 revisado",
    ]);
  });

  it("recusa operação fora do vocabulário e mensagem vazia", () => {
    expect(() => appendLog(fx.root, "inventada", "x")).toThrow(/operação/);
    expect(() => appendLog(fx.root, "edit", "  ")).toThrow(/mensagem/);
  });

  it("readLogTail devolve as últimas N entradas", () => {
    const day = new Date("2026-10-03T12:00:00Z");
    for (let i = 1; i <= 5; i++) appendLog(fx.root, "edit", `m${i}`, day);
    expect(readLogTail(fx.root, 2).map((e) => e.message)).toEqual(["m4", "m5"]);
  });

  it("parseLog aponta linhas de entrada malformadas", () => {
    const parsed = parseLog("# Log da wiki\n\n## [2026-10-03] edit | ok\n## [ontem] edit | ruim\n");
    expect(parsed.entries).toHaveLength(1);
    expect(parsed.invalid).toEqual([4]);
  });
});

describe("wiki/index-gen", () => {
  let fx: Fixture;
  beforeEach(() => {
    fx = makeFixture();
    fx.write("docs/adr/ADR-0001-um-loop.md", ADR_1);
    fx.write("docs/spec/SPEC-0001-fiacao.md", SPEC_1);
    fx.write(
      "docs/concepts/loop.md",
      "---\ntitle: Loop\ntype: concept\nstatus: vigente\nupdated: 2026-10-01\nsummary: Como o loop funciona\nsources: docs/adr/ADR-0001-um-loop.md\n---\n\n# Loop\n",
    );
  });
  afterEach(() => fx.cleanup());

  it("lista cada documento por seção com link relativo ao índice", () => {
    const md = renderIndex(loadDocs(fx.root));
    expect(md).toContain("## ADRs");
    expect(md).toContain("| ID | Título | Resumo | Status |");
    expect(md).toContain("| [ADR-0001](adr/ADR-0001-um-loop.md) | Um loop só | Texto. | aceito |");
    expect(md).toContain("| [SPEC-0001](spec/SPEC-0001-fiacao.md) | Fiação | Texto. | proposta |");
    expect(md).toContain("| [Loop](concepts/loop.md) | Como o loop funciona | vigente |");
  });

  it("Q63: o resumo de uma linha vem do summary ou da seção que decide (Decisão, Objetivo, Pergunta)", () => {
    fx.write(
      "docs/adr/ADR-0002-wiki.md",
      "# ADR-0002: Wiki\n\n- **Status:** aceito\n\n## Contexto\nRuído.\n\n## Decisão\n\n`docs/` vira uma **wiki** mantida por agentes. Segunda frase.\n",
    );
    fx.write(
      "docs/spec/SPEC-0002-longa.md",
      `# SPEC-0002 — Longa\n\n- **Status:** proposta\n\n## 2. Objetivo e não objetivos\n\n- ${"palavra ".repeat(40)}\n`,
    );
    fx.write(
      "docs/research/RESEARCH-0001-x.md",
      "---\ntitle: X\nsummary: Resumo do frontmatter\n---\n# RESEARCH-0001 — X\n\n- **Status:** concluída\n\n## Pergunta\nOutra.\n",
    );
    const md = renderIndex(loadDocs(fx.root));
    expect(md).toContain("| Wiki | `docs/` vira uma wiki mantida por agentes. | aceito |");
    expect(md).toContain("| X | Resumo do frontmatter | concluída |");
    const longa = md.split("\n").find((l) => l.includes("SPEC-0002")) ?? "";
    expect(longa).toContain("…");
    expect(longa.length).toBeLessThan(260);
  });

  it("é determinístico: mesma entrada, mesmo texto", () => {
    const docs = loadDocs(fx.root);
    expect(renderIndex(docs)).toBe(renderIndex(docs));
  });
});
