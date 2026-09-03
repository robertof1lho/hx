import { expect, test } from "bun:test";
// paridade: reference/tests/test_skills.py
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseFrontmatter } from "../../src/skills/frontmatter.ts";
import { catalog, loadSkills, skillTools } from "../../src/skills/loader.ts";

test("parseFrontmatter: chave: valor, sem YAML", () => {
  const { meta, body } = parseFrontmatter('---\nname: x\ndescription: "d d"\n---\ncorpo\n');
  expect(meta.name).toBe("x");
  expect(meta.description).toBe("d d");
  expect(body.trim()).toBe("corpo");
});

test("parseFrontmatter: sem frontmatter devolve meta vazio", () => {
  const { meta, body } = parseFrontmatter("só corpo");
  expect(meta).toEqual({});
  expect(body).toBe("só corpo");
});

function skillDir(): string {
  const d = mkdtempSync(join(tmpdir(), "hx-sk-"));
  mkdirSync(join(d, "adr"));
  writeFileSync(
    join(d, "adr", "SKILL.md"),
    "---\nname: adr\ndescription: Como registrar um ADR.\n---\n# Passo a passo\n1. ...\n",
  );
  writeFileSync(join(d, "adr", "template.md"), "modelo");
  return d;
}

test("catalogo expoe so nome e descricao (A6)", () => {
  const skills = loadSkills([skillDir()]);
  const cat = catalog(skills);
  expect(cat).toContain("adr: Como registrar um ADR.");
  expect(cat).not.toContain("Passo a passo"); // o corpo NAO entra no catalogo
});

test("skill_open carrega o corpo e lista arquivos de apoio", async () => {
  const skills = loadSkills([skillDir()]);
  const open = skillTools(skills)[0]!;
  const out = await open.fn({ name: "adr" });
  expect(out).toContain("Passo a passo");
  expect(out).toContain("template.md");
});
