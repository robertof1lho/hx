// ADR-0035: o curador worker não grava em docs/adr/ (protegido); devolve o texto do ADR no
// relatório e o harness o grava no número reservado, sempre `proposta`, nunca sobre ADR alheio.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { deliverProposedAdr, extractProposedAdr } from "../../src/wiki/proposed-adr.ts";
import { ADR_1, type Fixture, healthy, makeFixture } from "./fixture.ts";

const ADR_TEXT = (n: string, status = "proposta") => `# ADR-${n}: Revisor lê a spec

- **Status:** ${status}
- **Data:** 2026-10-08
- **Relacionados:** ADR-0001

## Contexto
O revisor aprova sem a spec.

## Decisão
O harness passa a spec ao revisor.

## Alternativas consideradas
| Alternativa | Por que não |
|---|---|
| Nada | o critério some |

## Consequências
Revisões mais caras.`;

const report = (body: string, fence = "```") =>
  `Resumo da run.\n\n## ADR proposta\n\n${fence}markdown\n${body}\n${fence}\n\nSuposições: nenhuma.`;

describe("extractProposedAdr", () => {
  test("acha o bloco cercado que abre com o H1 do número reservado", () => {
    const got = extractProposedAdr(report(ADR_TEXT("0002")), "0002");
    expect(got?.title).toBe("Revisor lê a spec");
    expect(got?.text.startsWith("# ADR-0002: Revisor lê a spec")).toBe(true);
    expect(got?.text).toContain("## Consequências");
  });

  test("aceita cerca de til e travessão no H1", () => {
    const body = ADR_TEXT("0002").replace("ADR-0002:", "ADR-0002 —");
    expect(extractProposedAdr(report(body, "~~~"), "0002")?.title).toBe("Revisor lê a spec");
  });

  test("ignora bloco de outro número e relatório sem bloco", () => {
    expect(extractProposedAdr(report(ADR_TEXT("0001")), "0002")).toBeNull();
    expect(extractProposedAdr("sem ADR nesta run", "0002")).toBeNull();
  });
});

describe("deliverProposedAdr", () => {
  let fx: Fixture;
  beforeEach(() => {
    fx = makeFixture();
    healthy(fx);
  });
  afterEach(() => fx.cleanup());

  test("grava no número reservado, com slug do título", () => {
    const out = deliverProposedAdr(fx.root, "0002", report(ADR_TEXT("0002")));
    expect(out).toEqual({ kind: "written", path: "docs/adr/ADR-0002-revisor-le-a-spec.md" });
    const text = readFileSync(join(fx.root, "docs/adr/ADR-0002-revisor-le-a-spec.md"), "utf-8");
    expect(text).toContain("- **Status:** proposed");
    expect(text.endsWith("\n")).toBe(true);
  });

  test("status `aceito` vira `proposed`: o curador não aceita decisões", () => {
    deliverProposedAdr(fx.root, "0002", report(ADR_TEXT("0002", "aceito")));
    const text = readFileSync(join(fx.root, "docs/adr/ADR-0002-revisor-le-a-spec.md"), "utf-8");
    expect(text).toContain("- **Status:** proposed");
    expect(text).not.toContain("aceito");
  });

  test("sem linha de Status, insere `proposed` logo após o H1", () => {
    const body = ADR_TEXT("0002").replace("- **Status:** proposta\n", "");
    deliverProposedAdr(fx.root, "0002", report(body));
    const text = readFileSync(join(fx.root, "docs/adr/ADR-0002-revisor-le-a-spec.md"), "utf-8");
    expect(text.split("\n").slice(0, 4)).toEqual([
      "# ADR-0002: Revisor lê a spec",
      "",
      "- **Status:** proposed",
      "- **Data:** 2026-10-08",
    ]);
  });

  test("sem bloco: nada é gravado", () => {
    expect(deliverProposedAdr(fx.root, "0002", "só a spec")).toEqual({ kind: "absent" });
  });

  test("ADR existente é imutável: número já ocupado por página alheia é recusado", () => {
    const out = deliverProposedAdr(fx.root, "0001", report(ADR_TEXT("0001")));
    expect(out.kind).toBe("refused");
    expect(readFileSync(join(fx.root, "docs/adr/ADR-0001-um-loop.md"), "utf-8")).toBe(ADR_1);
  });

  test("a página que a própria run gravou pode ser regravada (CORRECT), inclusive com outro título", () => {
    const first = deliverProposedAdr(fx.root, "0002", report(ADR_TEXT("0002")));
    if (first.kind !== "written") throw new Error("esperava gravação");
    const renamed = ADR_TEXT("0002").replace("Revisor lê a spec", "Spec chega ao revisor");
    const second = deliverProposedAdr(fx.root, "0002", report(renamed), first.path);
    expect(second).toEqual({ kind: "written", path: "docs/adr/ADR-0002-spec-chega-ao-revisor.md" });
    expect(existsSync(join(fx.root, first.path))).toBe(false);
  });

  test("título sem caracteres aproveitáveis é recusado", () => {
    const body = ADR_TEXT("0002").replace("Revisor lê a spec", "!!!");
    expect(deliverProposedAdr(fx.root, "0002", report(body)).kind).toBe("refused");
  });
});
