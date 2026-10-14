import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { loadDocs, statusKey } from "../../src/wiki/docs.ts";
import { ADR_1, type Fixture, SPEC_1, makeFixture } from "./fixture.ts";

describe("wiki/docs", () => {
  let fx: Fixture;
  beforeEach(() => {
    fx = makeFixture();
  });
  afterEach(() => fx.cleanup());

  it("lê o cabeçalho em bullets das ADRs/SPECs legadas", () => {
    fx.write("docs/adr/ADR-0001-um-loop.md", ADR_1);
    fx.write("docs/spec/SPEC-0001-fiacao.md", SPEC_1);
    const docs = loadDocs(fx.root);
    const adr = docs.find((d) => d.id === "ADR-0001");
    expect(adr?.kind).toBe("adr");
    expect(adr?.title).toBe("ADR-0001: Um loop só");
    expect(adr?.status).toBe("aceito");
    expect(adr?.date).toBe("2026-08-30");
    expect(adr?.path).toBe("docs/adr/ADR-0001-um-loop.md");
    const spec = docs.find((d) => d.id === "SPEC-0001");
    expect(spec?.fields["depende de"]).toBe("ADR-0001");
  });

  it("lê frontmatter de conceitos e de fontes brutas", () => {
    fx.write(
      "docs/concepts/loop.md",
      "---\ntitle: Loop\ntype: concept\nstatus: vigente\nupdated: 2026-10-01\n---\n\n# Loop\n",
    );
    fx.write("docs/raw/a.md", "---\nsource_url: https://x\ningested: 2026-10-01\n---\n\ncorpo\n");
    const docs = loadDocs(fx.root);
    const concept = docs.find((d) => d.kind === "concept");
    expect(concept?.status).toBe("vigente");
    expect(concept?.date).toBe("2026-10-01");
    expect(concept?.id).toBeNull();
    expect(docs.find((d) => d.kind === "raw")?.meta.source_url).toBe("https://x");
  });

  it("ignora index, log, WIKI e templates", () => {
    fx.write("docs/index.md", "# i");
    fx.write("docs/log.md", "# l");
    fx.write("docs/WIKI.md", "# w");
    fx.write("docs/templates/ADR.md", "# ADR-{{NUMBER}}");
    expect(loadDocs(fx.root)).toEqual([]);
  });

  it("statusKey normaliza a primeira palavra para a forma inglesa canônica", () => {
    expect(statusKey("Substituído por SPEC-0005 (Bun…)")).toBe("superseded");
    expect(statusKey("superseded by SPEC-0005 (Bun…)")).toBe("superseded");
    expect(statusKey("implementada (merge abc)")).toBe("implemented");
    expect(statusKey("implemented (merge abc)")).toBe("implemented");
    expect(statusKey("proposta")).toBe("proposed");
    expect(statusKey("Proposed")).toBe("proposed");
    expect(statusKey("aceito (emendado por ADR-0009)")).toBe("accepted");
    expect(statusKey("rascunho")).toBe("draft");
    expect(statusKey("vigente")).toBe("current");
    expect(statusKey("concluída")).toBe("done");
    expect(statusKey("parcial")).toBe("partial");
    expect(statusKey("contestado")).toBe("contested");
    expect(statusKey("desconhecido")).toBe("desconhecido");
    expect(statusKey(null)).toBeNull();
  });
});
