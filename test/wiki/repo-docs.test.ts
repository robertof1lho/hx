// A wiki do próprio hx: o gate `wiki` do config.toml roda isto no `hx check`, e este teste
// garante que os arquivos de esquema em disco não derivam dos embutidos em src/wiki.
import { describe, expect, it } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { lintWiki } from "../../src/wiki/lint.ts";
import { TEMPLATES, type TemplateName, WIKI_SCHEMA } from "../../src/wiki/templates.ts";

const ROOT = join(import.meta.dir, "..", "..");

describe("wiki do repositório", () => {
  it("não tem erros de lint (avisos são backlog e não reprovam)", () => {
    const errors = lintWiki({ root: ROOT }).filter((f) => f.severity === "error");
    expect(errors).toEqual([]);
  });

  it("docs/WIKI.md é o esquema embutido", () => {
    expect(readFileSync(join(ROOT, "docs/WIKI.md"), "utf-8")).toBe(WIKI_SCHEMA);
  });

  it("docs/templates/{ADR,SPEC,RESEARCH,CONCEPT}.md são os templates embutidos", () => {
    for (const name of Object.keys(TEMPLATES) as TemplateName[]) {
      const path = join(ROOT, "docs/templates", `${name}.md`);
      expect(existsSync(path)).toBe(true);
      expect(readFileSync(path, "utf-8")).toBe(TEMPLATES[name]);
    }
  });
});
