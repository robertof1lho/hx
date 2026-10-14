import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { loadDocs } from "../../src/wiki/docs.ts";
import { DOMAIN_REQUIRED_FROM, checkSpecComplete } from "../../src/wiki/spec-check.ts";
import { TEMPLATES } from "../../src/wiki/templates.ts";
import { ENGLISH_SPEC } from "./fixture.ts";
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
    expect(checkSpecComplete(fx.root, "SPEC-0002")).toContain("falta a seção 'Out of scope'");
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

  // SPEC-0016 D1: §Domínio obrigatória nas specs novas; §Modelo e §Plano opcionais.
  const NEW = COMPLETE.replace("2026-10-03", DOMAIN_REQUIRED_FROM);
  const DOMAIN = "## 2. Domínio\n- **Contexto:** —\n- **Termos:** Revisor\n\n## 2. Decisões";

  it("o template traz §Domain, §Model e §Plan opcionais e a dica EARS, em inglês", () => {
    for (const piece of [
      "- **Status:** proposed",
      "- **Date:** {{DATE}}",
      "## 1. Problem",
      "## 2. Domain",
      "- **Context:**",
      "- **Terms:**",
      "## 3. Decisions",
      "## 4. Model (optional)",
      "| Invariant | Command | Event | States |",
      "## 5. Acceptance criteria",
      "| # | Criterion | How to verify |",
      "## 6. Plan (optional)",
      "| T# | Criteria | Change | Depends |",
      "## 7. Out of scope",
      "## 8. Risks and open questions",
      "WHEN <trigger>, THE SYSTEM SHALL <response>",
    ]) {
      expect(TEMPLATES.SPEC).toContain(piece);
    }
  });

  it("spec nova sem §Domínio reprova", () => {
    put(NEW);
    expect(checkSpecComplete(fx.root, "SPEC-0002")).toEqual(["falta a seção 'Domain'"]);
  });

  it("spec nova com §Domínio e sem §Modelo/§Plano passa", () => {
    put(NEW.replace("## 2. Decisões", DOMAIN));
    expect(checkSpecComplete(fx.root, "SPEC-0002")).toEqual([]);
  });

  it("spec nova com §Modelo e §Plano preenchidos passa", () => {
    put(
      NEW.replace("## 2. Decisões", DOMAIN).replace(
        "## 4. Fora de escopo",
        [
          "## 4. Modelo",
          "| Invariante | Comando | Evento | Estados |",
          "|---|---|---|---|",
          "| Revisão sempre lê a spec (F1) | Revisar | RevisaoFeita | aberta → revisada |",
          "",
          "## 6. Plano",
          "| T# | Critérios | Altere | Depende |",
          "|---|---|---|---|",
          "| T1 | F1, F2 | `src/orchestrator/machine.ts` | — |",
          "",
          "## 7. Fora de escopo",
        ].join("\n"),
      ),
    );
    expect(checkSpecComplete(fx.root, "SPEC-0002")).toEqual([]);
  });

  it("spec anterior ao corte não precisa de §Domínio", () => {
    put(COMPLETE);
    expect(checkSpecComplete(fx.root, "SPEC-0002")).not.toContain("falta a seção 'Domain'");
  });

  it("spec em inglês completa não tem pendências", () => {
    put(ENGLISH_SPEC("SPEC-0002", DOMAIN_REQUIRED_FROM));
    expect(checkSpecComplete(fx.root, "SPEC-0002")).toEqual([]);
  });

  it("spec em inglês sem §Domain e sem §Out of scope reprova", () => {
    put(
      ENGLISH_SPEC("SPEC-0002", DOMAIN_REQUIRED_FROM)
        .replace(/## 2\. Domain\n[\s\S]*?(?=## 3\.)/, "")
        .replace("## 7. Out of scope\nHuman review.\n\n", ""),
    );
    expect(checkSpecComplete(fx.root, "SPEC-0002")).toEqual([
      "falta a seção 'Out of scope'",
      "falta a seção 'Domain'",
    ]);
  });

  it("texto do template antigo em português ainda reprova", () => {
    put(
      COMPLETE.replace(
        "Revisão humana.",
        "O que esta spec deliberadamente não faz, e o gatilho para fazer depois.",
      ),
    );
    expect(checkSpecComplete(fx.root, "SPEC-0002").join("\n")).toContain("texto do template");
  });

  it("nenhuma spec existente do repositório passa a reprovar por §Domínio", () => {
    const root = join(import.meta.dir, "../..");
    const specs = loadDocs(root).filter((d) => d.kind === "spec" && d.id !== null);
    expect(specs.length).toBeGreaterThan(0);
    for (const d of specs) {
      expect(checkSpecComplete(root, d.id ?? "")).not.toContain("falta a seção 'Domain'");
    }
  });
});
