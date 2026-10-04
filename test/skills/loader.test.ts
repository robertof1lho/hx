import { expect, test } from "bun:test";
// paridade: reference/tests/test_skills.py
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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

test("D7: todo caminho do manifesto existe a partir do projectRoot", async () => {
  const project = mkdtempSync(join(tmpdir(), "hx-proj-"));
  const home = mkdtempSync(join(tmpdir(), "hx-home-"));
  const roots = [
    join(project, ".hx/lib/skills"),
    join(home, "skills"),
    join(project, ".ai/skills"),
  ];
  for (const [i, root] of roots.entries()) {
    mkdirSync(join(root, `s${i}`, "scripts"), { recursive: true });
    writeFileSync(join(root, `s${i}`, "SKILL.md"), `---\nname: s${i}\ndescription: d\n---\nc\n`);
    writeFileSync(join(root, `s${i}`, "scripts", "x.sh"), "echo");
    writeFileSync(join(root, `s${i}`, "ref.md"), "ref");
  }
  const open = skillTools(loadSkills(roots), project)[0]!;
  for (const name of ["s0", "s1", "s2"]) {
    const out = await open.fn({ name });
    const m = out.match(/\[support files in this skill: (\[.*\])\]/);
    expect(m).not.toBeNull();
    const paths = JSON.parse(m![1]!) as string[];
    expect(paths.length).toBe(2);
    for (const p of paths) expect(existsSync(resolve(project, p))).toBe(true);
  }
});

test("D7: apoio de skill fora do projectRoot é legível via skill_open(file)", async () => {
  const project = mkdtempSync(join(tmpdir(), "hx-proj-"));
  const open = skillTools(loadSkills([skillDir()]), project)[0]!;
  expect(await open.fn({ name: "adr", file: "template.md" })).toBe("modelo");
  expect(await open.fn({ name: "adr", file: "../../etc/passwd" })).toMatch(/^ERROR: /);
  expect(await open.fn({ name: "adr", file: "nao-existe.md" })).toMatch(/^ERROR: /);
  expect(await open.fn({ name: "nao-existe" })).toMatch(
    /^ERROR: skill 'nao-existe' does not exist/,
  );
});
