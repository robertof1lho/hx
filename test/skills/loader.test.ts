import { expect, test } from "bun:test";
// paridade: reference/tests/test_skills.py
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseFrontmatter } from "../../src/skills/frontmatter.ts";
import {
  type Skill,
  catalog,
  catalogBlock,
  loadSkills,
  scopeCatalog,
  skillTools,
  visibleSkills,
} from "../../src/skills/loader.ts";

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

// ADR-0033 (X2/X4): catálogo por perfil.
function sk(name: string, audience?: "operator"): Skill {
  return {
    name,
    description: `d ${name}`,
    path: `/x/${name}/SKILL.md`,
    body: "",
    ...(audience ? { audience } : {}),
  };
}
const KIT: Record<string, Skill> = {
  tdd: sk("tdd"),
  wiki: sk("wiki"),
  "hx-orientation": sk("hx-orientation", "operator"),
};
const COM_SKILL = { tools: ["read_file", "skill_open"], runtime: "model" };

test("ADR-0033: audience: operator no frontmatter vira Skill.audience", () => {
  const d = mkdtempSync(join(tmpdir(), "hx-sk-aud-"));
  mkdirSync(join(d, "op"));
  writeFileSync(
    join(d, "op", "SKILL.md"),
    "---\nname: op\ndescription: d\naudience: operator\n---\nc\n",
  );
  mkdirSync(join(d, "dev"));
  writeFileSync(join(d, "dev", "SKILL.md"), "---\nname: dev\ndescription: d\n---\nc\n");
  const skills = loadSkills([d]);
  expect(skills.op?.audience).toBe("operator");
  expect(skills.dev?.audience).toBeUndefined();
});

test("ADR-0033: sem `skills:` o perfil vê todas menos as de operador; com lista, só as listadas", () => {
  expect(Object.keys(visibleSkills(KIT))).toEqual(["tdd", "wiki"]);
  expect(Object.keys(visibleSkills(KIT, COM_SKILL))).toEqual(["tdd", "wiki"]);
  expect(
    Object.keys(visibleSkills(KIT, { ...COM_SKILL, skills: ["wiki", "hx-orientation"] })),
  ).toEqual(["wiki", "hx-orientation"]);
  expect(visibleSkills(KIT, { ...COM_SKILL, skills: [] })).toEqual({});
});

test("ADR-0033 (X4): perfil com lista de ferramentas sem skill_open não recebe catálogo", () => {
  const revisor = { tools: ["read_file", "grep"], runtime: "model" };
  expect(visibleSkills(KIT, revisor)).toEqual({});
  expect(catalogBlock(KIT, revisor)).toBe("");
  // lista vazia = registry inteiro (skill_open incluída); runtime externo segue como antes
  expect(catalogBlock(KIT, { tools: [], runtime: "model" })).toContain("- tdd:");
  expect(catalogBlock(KIT, { tools: ["read_file"], runtime: "claude_agent" })).toContain("- tdd:");
});

test("ADR-0033: scopeCatalog troca o bloco do contexto pelo do perfil, ou o tira", () => {
  const ctx = `<project_instructions>\nregras\n</project_instructions>\n\n${catalogBlock(KIT)}\n\n<plan>\n<available_skills> citado\n</plan>`;
  const so = scopeCatalog(ctx, KIT, { ...COM_SKILL, skills: ["wiki"] });
  expect(so).toContain("<available_skills>\n- wiki: d wiki\n</available_skills>");
  expect(so).not.toContain("- tdd:");
  expect(so).toContain("<plan>\n<available_skills> citado\n</plan>");
  const sem = scopeCatalog(ctx, KIT, { tools: ["read_file"], runtime: "model" });
  expect(sem).toBe(
    "<project_instructions>\nregras\n</project_instructions>\n\n<plan>\n<available_skills> citado\n</plan>",
  );
  expect(scopeCatalog(catalogBlock(KIT), KIT, { tools: ["grep"], runtime: "model" })).toBe("");
  expect(scopeCatalog("sem catálogo", KIT, COM_SKILL)).toBe("sem catálogo");
  expect(catalog(visibleSkills(KIT))).not.toContain("hx-orientation");
});

test("K3: as eager do perfil não se repetem no catálogo dele; catálogo vazio some", () => {
  const viewer = { ...COM_SKILL, eagerSkills: ["tdd"] };
  expect(Object.keys(visibleSkills(KIT, viewer))).toEqual(["wiki"]);
  expect(catalogBlock(KIT, viewer)).not.toContain("- tdd:");
  // só a eager listada em `skills:` (o researcher): nada a listar, sem bloco
  const so = { ...COM_SKILL, skills: ["tdd"], eagerSkills: ["tdd"] };
  expect(catalogBlock(KIT, so)).toBe("");
  expect(scopeCatalog(`a\n\n${catalogBlock(KIT)}\n\nb`, KIT, so)).toBe("a\n\nb");
  // sem perfil, o bloco padrão sai sempre (é o que scopeCatalog troca)
  expect(catalogBlock({})).toContain("(no skills available)");
});
