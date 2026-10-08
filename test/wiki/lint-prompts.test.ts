// Lint de skills e perfis (RESEARCH-0004) e dos links código→docs `decisão:`. Entram no
// `hx wiki lint`, que é o portão do `bun run check`.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadSkills } from "../../src/skills/loader.ts";
import { CATALOG_DESCRIPTION_LIMIT } from "../../src/wiki/lint-prompts.ts";
import { lintWiki } from "../../src/wiki/lint.ts";
import { type Fixture, NOW, healthy, makeFixture, syncIndex } from "./fixture.ts";

const PROMPT_RULES = new Set([
  "frontmatter-incompleto",
  "nome-invalido",
  "descricao-invalida",
  "descricao-truncada",
  "use-when-ausente",
  "corpo-longo",
  "sumario-ausente",
  "referencia-aninhada",
  "ferramenta-desconhecida",
  "decisao-sem-adr",
  "decisao-quebrada",
  "decisao-substituida",
]);

const GOOD_DESC =
  "Do one thing well for the test suite. Use when a test needs a compliant skill; when checking the lint.";

function skill(name: string, description: string = GOOD_DESC, body = "# Title\n\nStep.\n"): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\n${body}`;
}

function lines(n: number, prefix = "line"): string {
  return Array.from({ length: n }, (_, i) => `${prefix} ${i}`).join("\n");
}

describe("wiki/lint — skills e perfis", () => {
  let fx: Fixture;
  beforeEach(() => {
    fx = makeFixture();
    healthy(fx);
  });
  afterEach(() => fx.cleanup());

  const found = (): string[] =>
    lintWiki({ root: fx.root, now: NOW })
      .filter((f) => PROMPT_RULES.has(f.rule))
      .map((f) => `${f.severity}:${f.rule}:${f.path}`)
      .sort();

  it("skill e perfil conformes passam", () => {
    fx.write(".ai/skills/boa/SKILL.md", skill("boa"));
    fx.write(".ai/skills/boa/ref.md", "# Ref\n\nDetail, no further pointer.\n");
    fx.write(".ai/agents/worker.md", skill("worker"));
    expect(found()).toEqual([]);
  });

  it("name e description ausentes", () => {
    fx.write(".ai/skills/x/SKILL.md", "---\nname: x\n---\n# X\n");
    fx.write(".ai/agents/y.md", "# Y sem frontmatter\n");
    expect(found()).toEqual([
      "error:frontmatter-incompleto:.ai/agents/y.md",
      "error:frontmatter-incompleto:.ai/skills/x/SKILL.md",
    ]);
  });

  it("name: até 64 caracteres, minúsculas/dígitos/hífen, sem palavra reservada, igual à pasta", () => {
    const long = "a".repeat(65);
    fx.write(`.ai/skills/${long}/SKILL.md`, skill(long));
    fx.write(".ai/skills/Maiuscula/SKILL.md", skill("Maiuscula"));
    fx.write(".ai/skills/claude-helper/SKILL.md", skill("claude-helper"));
    fx.write(".ai/skills/pasta/SKILL.md", skill("outro-nome"));
    fx.write(".ai/agents/perfil.md", skill("outro-perfil"));
    fx.write(`.ai/skills/${"b".repeat(64)}/SKILL.md`, skill("b".repeat(64)));
    expect(found()).toEqual([
      "error:nome-invalido:.ai/agents/perfil.md",
      "error:nome-invalido:.ai/skills/Maiuscula/SKILL.md",
      `error:nome-invalido:.ai/skills/${long}/SKILL.md`,
      "error:nome-invalido:.ai/skills/claude-helper/SKILL.md",
      "error:nome-invalido:.ai/skills/pasta/SKILL.md",
    ]);
  });

  it("description: até 1024 caracteres e sem tag XML", () => {
    const pad = (n: number): string => `${GOOD_DESC} ${"z".repeat(n - GOOD_DESC.length - 1)}`;
    fx.write(".ai/skills/longa/SKILL.md", skill("longa", pad(1025)));
    fx.write(".ai/skills/xml/SKILL.md", skill("xml", `${GOOD_DESC} <example>x</example>`));
    fx.write(".ai/skills/limite/SKILL.md", skill("limite", pad(1024)));
    const f = found();
    expect(f).toContain("error:descricao-invalida:.ai/skills/longa/SKILL.md");
    expect(f).toContain("error:descricao-invalida:.ai/skills/xml/SKILL.md");
    expect(f).not.toContain("error:descricao-invalida:.ai/skills/limite/SKILL.md");
  });

  it("description acima do corte do catálogo do hx é aviso", () => {
    const desc = `${GOOD_DESC} ${"z".repeat(CATALOG_DESCRIPTION_LIMIT)}`;
    fx.write(".ai/skills/corte/SKILL.md", skill("corte", desc));
    expect(found()).toEqual(["warning:descricao-truncada:.ai/skills/corte/SKILL.md"]);
  });

  it("o corte do lint é o mesmo do loader de skills", () => {
    const desc = "y".repeat(CATALOG_DESCRIPTION_LIMIT + 50);
    fx.write(".ai/skills/corte/SKILL.md", skill("corte", desc));
    const loaded = loadSkills([join(fx.root, ".ai/skills")]).corte;
    expect(loaded?.description.length).toBe(CATALOG_DESCRIPTION_LIMIT);
  });

  it('description sem a cláusula "Use when"', () => {
    fx.write(".ai/skills/sem/SKILL.md", skill("sem", "Does a thing for tests."));
    fx.write(".ai/agents/sem.md", skill("sem", "Does a thing. Use before anything else."));
    expect(found()).toEqual([
      "error:use-when-ausente:.ai/agents/sem.md",
      "error:use-when-ausente:.ai/skills/sem/SKILL.md",
    ]);
  });

  it("corpo com 500 linhas ou mais", () => {
    const body = `# T\n\n## Contents\n- a\n\n${lines(500)}\n`;
    fx.write(".ai/skills/grande/SKILL.md", skill("grande", GOOD_DESC, body));
    fx.write(
      ".ai/skills/cabe/SKILL.md",
      skill("cabe", GOOD_DESC, `# T\n\n## Contents\n- a\n\n${lines(480)}\n`),
    );
    expect(found()).toEqual(["error:corpo-longo:.ai/skills/grande/SKILL.md"]);
  });

  it("arquivo com mais de 100 linhas precisa de sumário antes da primeira seção", () => {
    const semSumario = `# T\n\n## Steps\n${lines(110)}\n`;
    const comSumario = `# T\n\n## Contents\n- Steps\n\n## Steps\n${lines(110)}\n`;
    const sumarioTarde = `# T\n\n## Steps\n${lines(110)}\n\n## Summary\n- x\n`;
    fx.write(".ai/skills/a/SKILL.md", skill("a", GOOD_DESC, semSumario));
    fx.write(".ai/skills/b/SKILL.md", skill("b", GOOD_DESC, comSumario));
    fx.write(".ai/skills/b/ref.md", semSumario);
    fx.write(".ai/agents/c.md", skill("c", GOOD_DESC, sumarioTarde));
    fx.write(".ai/agents/d.md", skill("d", GOOD_DESC, `# T\n\n## Steps\n${lines(80)}\n`));
    expect(found()).toEqual([
      "error:sumario-ausente:.ai/agents/c.md",
      "error:sumario-ausente:.ai/skills/a/SKILL.md",
      "error:sumario-ausente:.ai/skills/b/ref.md",
    ]);
  });

  it("referências a um nível: arquivo de apoio não aponta para outro arquivo da skill", () => {
    fx.write(".ai/skills/r/SKILL.md", skill("r", GOOD_DESC, "# R\n\nSee `a.md` and `b.md`.\n"));
    fx.write(".ai/skills/r/a.md", "# A\n\nThen open `b.md` for the rest.\n");
    fx.write(".ai/skills/r/b.md", "# B\n\nBack to SKILL.md is fine.\n");
    expect(found()).toEqual(["error:referencia-aninhada:.ai/skills/r/a.md"]);
  });

  it("perfil cujo tools: lista ferramenta desconhecida (o run quebraria ao montar o registro)", () => {
    const profile = (name: string, tools: string) =>
      `---\nname: ${name}\ndescription: ${GOOD_DESC}\ntools: ${tools}\n---\n# Body\n`;
    fx.write(".ai/agents/ok.md", profile("ok", "read_file, grep, lsp_hover, mcp__github__*"));
    fx.write(".ai/agents/bad.md", profile("bad", "read_file, bash, complete_task"));
    expect(found()).toEqual(["error:ferramenta-desconhecida:.ai/agents/bad.md"]);
    const msg = lintWiki({ root: fx.root, now: NOW }).find(
      (f) => f.rule === "ferramenta-desconhecida",
    )?.message;
    expect(msg).toContain("bash");
    expect(msg).toContain("complete_task");
  });
});

describe("wiki/lint — links código→docs (decisão:)", () => {
  let fx: Fixture;
  beforeEach(() => {
    fx = makeFixture();
    healthy(fx);
  });
  afterEach(() => fx.cleanup());

  const found = (): string[] =>
    lintWiki({ root: fx.root, now: NOW })
      .filter((f) => f.rule.startsWith("decisao-"))
      .map((f) => `${f.severity}:${f.rule}:${f.path}`)
      .sort();

  const src = (rel: string, text: string): void => {
    const abs = join(fx.root, rel);
    mkdirSync(join(abs, ".."), { recursive: true });
    writeFileSync(abs, text);
  };

  it("aceita um ADR que existe", () => {
    src("src/a.ts", "// decisão: ADR-0001 — um loop só\nexport const a = 1;\n");
    expect(found()).toEqual([]);
  });

  it("rejeita ADR inexistente", () => {
    src("src/a.ts", "export const a = 1;\n// decisão: ADR-9999\n");
    expect(found()).toEqual(["error:decisao-quebrada:src/a.ts:2"]);
  });

  it("rejeita o marcador sem ID de ADR", () => {
    src("src/sub/b.ts", "// decisão: SPEC-0001\n// decisão: ver wiki\n");
    expect(found()).toEqual([
      "error:decisao-sem-adr:src/sub/b.ts:1",
      "error:decisao-sem-adr:src/sub/b.ts:2",
    ]);
  });

  it("ADR substituído exige nota na própria linha", () => {
    fx.write(
      "docs/adr/ADR-0002-velho.md",
      "# ADR-0002: Velho\n\n- **Status:** substituído por ADR-0001\n- **Data:** 2026-08-01\n\nTexto.\n",
    );
    syncIndex(fx);
    src("src/c.ts", "// decisão: ADR-0002\n// decisão: ADR-0002 (substituído por ADR-0001)\n");
    expect(found()).toEqual(["error:decisao-substituida:src/c.ts:1"]);
  });
});
