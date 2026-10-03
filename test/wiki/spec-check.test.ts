import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { checkSpecComplete } from "../../src/wiki/spec-check.ts";
import { TEMPLATES } from "../../src/wiki/templates.ts";
import { type Fixture, makeFixture } from "./fixture.ts";

const COMPLETE = `# SPEC-0002 — Fluxo de revisão

- **Status:** proposta
- **Data:** 2026-10-03
- **Depende de:** ADR-0001
- **Fontes:**

## 1. Problema
O revisor aprova diffs sem ler a spec (run 20261003T1, \`src/orchestrator/machine.ts:778\`).

## 2. Decisões
D1. O harness passa a spec ao revisor, porque sem ela o critério não existe.

## 3. Critérios de aceite
| # | Critério | Como se verifica |
|---|---|---|
| F1 | O revisor recebe a spec | teste \`review recebe spec\` em test/orchestrator |
| F2 | Sem spec, o fluxo antigo continua | \`bun test\` verde |

## 4. Fora de escopo
Revisão humana.

## 5. Riscos e perguntas abertas
Nenhuma.
`;

describe("wiki/spec-check", () => {
  let fx: Fixture;
  beforeEach(() => {
    fx = makeFixture();
  });
  afterEach(() => fx.cleanup());

  const put = (text: string): void => fx.write("docs/spec/SPEC-0002-fluxo.md", text);

  it("spec completa não tem pendências", () => {
    put(COMPLETE);
    expect(checkSpecComplete(fx.root, "SPEC-0002")).toEqual([]);
  });

  it("spec inexistente", () => {
    expect(checkSpecComplete(fx.root, "SPEC-0002")).toEqual(["SPEC-0002 não existe em docs/spec/"]);
  });

  it("o template recém-criado reprova: tudo ainda é texto de instrução", () => {
    put(
      TEMPLATES.SPEC.replaceAll("{{NUMBER}}", "0002")
        .replaceAll("{{TITLE}}", "X")
        .replaceAll("{{DATE}}", "2026-10-03"),
    );
    const issues = checkSpecComplete(fx.root, "SPEC-0002");
    expect(issues.some((i) => i.includes("texto do template"))).toBe(true);
    expect(issues.some((i) => i.includes("marcador de preenchimento"))).toBe(true);
  });

  it("seção obrigatória ausente", () => {
    put(COMPLETE.replace("## 4. Fora de escopo\nRevisão humana.\n\n", ""));
    expect(checkSpecComplete(fx.root, "SPEC-0002")).toContain("falta a seção 'Fora de escopo'");
  });

  it("critério sem 'Como se verifica' preenchido", () => {
    put(
      COMPLETE.replace(
        "| F2 | Sem spec, o fluxo antigo continua | `bun test` verde |",
        "| F2 | Sem spec, o fluxo antigo continua |  |",
      ),
    );
    expect(checkSpecComplete(fx.root, "SPEC-0002").join("\n")).toContain("F2");
  });

  it("tabela de critérios sem nenhuma linha", () => {
    put(COMPLETE.replace(/\| F1[^\n]*\n\| F2[^\n]*\n/, ""));
    expect(checkSpecComplete(fx.root, "SPEC-0002")).toContain(
      "a tabela de critérios não tem nenhuma linha",
    );
  });

  it("marcador de preenchimento <...> esquecido", () => {
    put(COMPLETE.replace("O revisor recebe a spec", "<comportamento observável>"));
    expect(checkSpecComplete(fx.root, "SPEC-0002").join("\n")).toContain(
      "<comportamento observável>",
    );
  });
});
