// SPEC-0016 L2: com `--spec`, o portão `spec-evidencia` cobra Estado e Evidência em toda
// linha de critério, e a evidência citada como caminho precisa existir.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { loadDocs } from "../../src/wiki/docs.ts";
import {
  checkWikiGate,
  criteriaTable,
  specEvidenceProblems,
  startWikiRun,
} from "../../src/wiki/gate.ts";
import { type Fixture, NOW, healthy, makeFixture, syncIndex } from "./fixture.ts";

const spec = (rows: string, header = "| # | Critério | Como se verifica | Estado | Evidência |") =>
  `# SPEC-0001 — Fiação

- **Status:** implementada
- **Data:** 2026-09-01
- **Depende de:** ADR-0001

## 3. Critérios de aceite
${header}
|---|---|---|---|---|
${rows}
`;

describe("wiki/gate spec-evidencia (SPEC-0016 L2)", () => {
  let fx: Fixture;
  beforeEach(() => {
    fx = makeFixture();
    healthy(fx);
    fx.write("src/loop.ts", "export const a = 1;\nexport const b = 2;\n");
    fx.write("test/loop.test.ts", "// t\n");
  });
  afterEach(() => fx.cleanup());

  function gate(body: string) {
    const run = startWikiRun(fx.root, "SPEC-0001");
    fx.write("docs/spec/SPEC-0001-fiacao.md", body);
    syncIndex(fx);
    return checkWikiGate(fx.root, run ?? { baseline: [], spec: "SPEC-0001" }, NOW);
  }

  it("passa com Estado e Evidência preenchidos e caminhos que existem", () => {
    const out = gate(
      spec(
        "| F1 | a | teste | ok | `test/loop.test.ts` |\n| F2 | b | leitura | ok | `src/loop.ts:2` |",
      ),
    );
    expect(out.output).toBe("wiki em dia");
    expect(out.passed).toBe(true);
  });

  it("falha sem as colunas Estado/Evidência", () => {
    const out = gate(
      spec("| F1 | a | teste |", "| # | Critério | Como se verifica |").replace(
        "|---|---|---|---|---|",
        "|---|---|---|",
      ),
    );
    expect(out.passed).toBe(false);
    expect(out.output).toContain("[spec-evidencia]");
    expect(out.output).toContain("`Estado` e `Evidência`");
  });

  it("falha com Estado ou Evidência vazios", () => {
    const out = gate(spec("| F1 | a | teste |  | `src/loop.ts:1` |\n| F2 | b | teste | ok | — |"));
    expect(out.passed).toBe(false);
    expect(out.output).toContain("F1: `Estado` vazio");
    expect(out.output).toContain("F2: `Evidência` vazia");
  });

  it("falha com test/ ou arquivo:linha inexistentes (ou linha além do fim)", () => {
    const out = gate(
      spec(
        "| F1 | a | t | ok | `test/sumiu.test.ts` |\n| F2 | b | t | ok | src/nada.ts:3 |\n| F3 | c | t | ok | `src/loop.ts:99` |",
      ),
    );
    expect(out.passed).toBe(false);
    expect(out.output).toContain("F1: `test/sumiu.test.ts` não existe");
    expect(out.output).toContain("F2: `src/nada.ts:3` não existe");
    expect(out.output).toContain("F3: `src/loop.ts:99` aponta além do fim");
  });

  it("aceita glob em test/ quando algum arquivo casa", () => {
    fx.write("docs/spec/SPEC-0001-fiacao.md", spec("| F1 | a | t | ok | `test/loop*.test.ts` |"));
    const doc = loadDocs(fx.root).find((d) => d.id === "SPEC-0001");
    expect(doc && specEvidenceProblems(fx.root, doc)).toEqual([]);
  });

  it("spec sem tabela de critérios não é cobrada (D1) e sem --spec nada muda", () => {
    expect(criteriaTable("# X\n\n## Problema\nTexto.\n")).toBeNull();
    const run = startWikiRun(fx.root, null);
    fx.write("docs/spec/SPEC-0001-fiacao.md", spec("| F1 | a | t |  |  |"));
    syncIndex(fx);
    expect(checkWikiGate(fx.root, run ?? { baseline: [], spec: null }, NOW).passed).toBe(true);
  });
});
