import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { affectedPages, impactNote, parseGitStatus } from "../../src/wiki/impact.ts";
import { ADR_1, type Fixture, healthy, makeFixture, syncIndex } from "./fixture.ts";

describe("wiki/impact", () => {
  it("parseGitStatus lê modificado, novo, renomeado e diretório não rastreado", () => {
    const out = [
      " M src/a.ts",
      "A  src/b.ts",
      "?? docs/novo/",
      "R  src/velho.ts -> src/novo.ts",
      "D  src/c.ts",
    ].join("\n");
    expect(parseGitStatus(out).sort()).toEqual(
      ["docs/novo/", "src/a.ts", "src/b.ts", "src/c.ts", "src/novo.ts", "src/velho.ts"].sort(),
    );
  });

  describe("affectedPages", () => {
    let fx: Fixture;
    beforeEach(() => {
      fx = makeFixture();
      healthy(fx);
    });
    afterEach(() => fx.cleanup());

    const cite = (paths: string): void => {
      fx.write("docs/adr/ADR-0001-um-loop.md", `${ADR_1}\nCódigo em ${paths}.\n`);
      syncIndex(fx);
    };

    it("página que cita um arquivo alterado é afetada", () => {
      cite("`src/loop.ts`");
      const hit = affectedPages(fx.root, ["src/loop.ts", "src/outro.ts"]);
      expect(hit).toEqual([{ page: "docs/adr/ADR-0001-um-loop.md", because: ["src/loop.ts"] }]);
    });

    it("citação de diretório casa com arquivo dentro dele", () => {
      cite("`src/kernel/`");
      expect(affectedPages(fx.root, ["src/kernel/loop.ts"])[0]?.because).toEqual(["src/kernel/"]);
    });

    it("nada alterado que a página cite: sem impacto", () => {
      cite("`src/loop.ts`");
      expect(affectedPages(fx.root, ["src/zzz.ts"])).toEqual([]);
    });

    it("página que a própria run já alterou não é cobrada de novo", () => {
      cite("`src/loop.ts`");
      expect(affectedPages(fx.root, ["src/loop.ts", "docs/adr/ADR-0001-um-loop.md"])).toEqual([]);
    });

    it("proposta e página substituída não entram", () => {
      fx.write(
        "docs/spec/SPEC-0001-fiacao.md",
        "# SPEC-0001 — Fiação\n\n- **Status:** proposta\n- **Data:** 2026-09-01\n\nCria `src/loop.ts`.\n",
      );
      syncIndex(fx);
      expect(affectedPages(fx.root, ["src/loop.ts"])).toEqual([]);
    });

    it("impactNote lista página e motivo, e é vazio sem impacto", () => {
      cite("`src/loop.ts`");
      const note = impactNote(affectedPages(fx.root, ["src/loop.ts"]));
      expect(note).toContain("docs/adr/ADR-0001-um-loop.md");
      expect(note).toContain("src/loop.ts");
      expect(impactNote([])).toBe("");
    });
  });
});
