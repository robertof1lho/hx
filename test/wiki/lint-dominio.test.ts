// SPEC-0016 D2: regra `dominio-coerente` (§Domínio, §Modelo e §Plano contra mapa, glossário e
// critérios da própria spec).
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { lintWiki } from "../../src/wiki/lint.ts";
import { TEMPLATES } from "../../src/wiki/templates.ts";
import { type Fixture, NOW, healthy, makeFixture, syncIndex } from "./fixture.ts";

const MAP = `# Mapa de contextos

| Contexto | Propósito | Glossário |
|---|---|---|
| Faturamento | Cobra o cliente | .ai/contexts/faturamento.md |
| Catálogo | Descreve o produto | .ai/CONTEXT.md |

## Relações
| De (upstream) | Para (downstream) | Padrão |
|---|---|---|
| Catálogo | Faturamento | Customer/Supplier |
`;

const GLOSSARY = `# Glossary

## Catálogo
### Produto (product)
Something sold.
`;

const CTX_FILE = `# Faturamento

## Fatura (invoice)
A bill.
`;

const CRITERIA = `## 5. Critérios de aceite
| # | Critério | Como se verifica |
|---|---|---|
| F1 | Fatura nunca fica negativa | teste \`fatura\` |
| F2 | Fatura emitida gera evento | teste \`evento\` |
`;

function spec(extra: string): string {
  return `# SPEC-0002 — Faturas

- **Status:** proposta
- **Data:** 2026-10-07
- **Depende de:** SPEC-0001

## 1. Problema
Texto.

${extra}

${CRITERIA}
## 7. Fora de escopo
Nada.
`;
}

const DOMAIN = `## 2. Domínio
- **Contexto:** Faturamento
- **Termos:** Fatura, \`Produto\``;

describe("wiki/lint dominio-coerente", () => {
  let fx: Fixture;
  beforeEach(() => {
    fx = makeFixture();
    healthy(fx);
    fx.write("docs/domain/mapa-de-contextos.md", MAP);
    fx.write(".ai/CONTEXT.md", GLOSSARY);
    fx.write(".ai/contexts/faturamento.md", CTX_FILE);
  });
  afterEach(() => fx.cleanup());

  const findings = (body: string): string[] => {
    fx.write("docs/spec/SPEC-0002-faturas.md", body);
    syncIndex(fx);
    return lintWiki({ root: fx.root, now: NOW })
      .filter((f) => f.rule === "dominio-coerente")
      .map((f) => `${f.severity}: ${f.message}`);
  };

  it("sem §Domínio, §Modelo e §Plano não há achado", () => {
    fx.write(".ai/CONTEXT.md", "");
    expect(findings(spec(""))).toEqual([]);
  });

  it("contexto no mapa e termos no glossário (CONTEXT.md e contexts/*.md) passam", () => {
    expect(findings(spec(DOMAIN))).toEqual([]);
  });

  it("contexto ausente do mapa é erro", () => {
    expect(findings(spec(DOMAIN.replace("Faturamento", "Estoque")))).toEqual([
      "error: contexto 'Estoque' ausente de docs/domain/mapa-de-contextos.md",
    ]);
  });

  it("contexto citado sem mapa é erro; '—' não cita contexto", () => {
    fx.write("docs/domain/mapa-de-contextos.md", "");
    expect(findings(spec(DOMAIN))).toEqual([
      "error: contexto 'Faturamento' citado, mas docs/domain/mapa-de-contextos.md não existe",
    ]);
    expect(findings(spec(DOMAIN.replace("Faturamento", "—")))).toEqual([]);
  });

  it("termo ausente do glossário é aviso", () => {
    expect(findings(spec(DOMAIN.replace("Fatura,", "Fatura, Estorno,")))).toEqual([
      "warning: termo 'Estorno' ausente do glossário (.ai/CONTEXT.md ou .ai/contexts/)",
    ]);
  });

  it("invariante da §Modelo sem ID de critério é erro", () => {
    const model = `## 4. Modelo
### Agregado Fatura
| Invariante | Comando | Evento | Estados |
|---|---|---|---|
| Total nunca negativo (F1) | Emitir | FaturaEmitida (F2) | rascunho → emitida |
| Fatura emitida não muda | Cancelar | FaturaCancelada | emitida → cancelada |`;
    expect(findings(spec(`${DOMAIN}\n\n${model}`))).toEqual([
      "error: invariante 'Fatura emitida não muda' não cita um ID de critério",
    ]);
  });

  it("§Plano: critério sem tarefa e arquivo repetido na mesma onda são erros", () => {
    const plan = `## 6. Plano
| T# | Critérios | Altere | Depende |
|---|---|---|---|
| T1 | F1 | \`src/fatura.ts\`, \`test/fatura.test.ts\` | — |
| T2 | — | \`src/fatura.ts\` | — |
| T3 | F1 | \`src/fatura.ts\` | T1 |`;
    expect(findings(spec(plan))).toEqual([
      "error: critério F2 não é coberto por nenhuma tarefa da §Plano",
      "error: arquivo 'src/fatura.ts' em T1 e T2, ambas da onda 1",
    ]);
  });

  it("§Plano coerente: ondas derivadas de Depende separam o mesmo arquivo", () => {
    const plan = `## 6. Plano
| T# | Critérios | Altere | Depende |
|---|---|---|---|
| T1 | F1 | \`src/fatura.ts\` | — |
| T2 | F2 | \`src/fatura.ts\` | T1 |`;
    expect(findings(spec(plan))).toEqual([]);
  });

  it("§Plano com dependência inexistente ou circular é erro", () => {
    const plan = `## 6. Plano
| T# | Critérios | Altere | Depende |
|---|---|---|---|
| T1 | F1 | a | T2 |
| T2 | F2 | b | T1, T9 |`;
    const got = findings(spec(plan));
    expect(got).toContain("error: tarefa T2 depende de T9, que não existe");
    expect(got.some((m) => m.includes("dependência circular"))).toBe(true);
  });

  it("spec recém-criada do template não gera achado", () => {
    expect(
      findings(
        TEMPLATES.SPEC.replaceAll("{{NUMBER}}", "0002")
          .replaceAll("{{TITLE}}", "Faturas")
          .replaceAll("{{DATE}}", "2026-10-07"),
      ),
    ).toEqual([]);
  });

  it("spec substituída não é conferida", () => {
    const body = spec(DOMAIN.replace("Faturamento", "Estoque")).replace(
      "proposta",
      "substituído por SPEC-0001",
    );
    expect(findings(body)).toEqual([]);
  });
});
