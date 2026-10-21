// Os 18 perfis de `.ai/agents/` (pesquisa de 2026-10-08: 8 reescritos, 3 juízes, 5 papéis
// opcionais; ADR-0037: o onboarder do `hx onboard`; ADR-0044: o pr-writer) carregam, passam no lint de prompts e não citam ferramenta nem skill que não existe.
// Perfil que nomeia uma skill ausente faz o `skill_open` do agente devolver ERROR; ferramenta
// ausente faz `ToolRegistry.subset` lançar no meio do run.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Spend, defaultBudget } from "../../src/kernel/budget.ts";
import { EventLog } from "../../src/kernel/events.ts";
import { parseFrontmatter } from "../../src/skills/frontmatter.ts";
import { loadProfiles } from "../../src/subagents/profiles.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import { REPORT_STATUSES, subagentTools } from "../../src/tools/subagent.ts";
import { lintPrompts } from "../../src/wiki/lint-prompts.ts";
import { loadWorkerPolicies } from "../../src/workers/config.ts";

const REPO = join(import.meta.dir, "..", "..");
const AGENTS = join(REPO, ".ai", "agents");

const JUIZES = ["completion-judge", "selection-judge", "proposal-arbiter"];
const OPCIONAIS = [
  "security-reviewer",
  "oracle",
  "test-engineer",
  "simplifier",
  "silent-failure-hunter",
];
const REESCRITOS = [
  "manager",
  "main",
  "implementer",
  "planner",
  "reader",
  "researcher",
  "reviewer",
  "curator",
];

// ADR-0037: roda as etapas do `hx onboard`; delegável como os demais (só o `main` fica de fora).
const ONBOARDING = ["onboarder"];
// ADR-0044 (emenda 2026-10-21): o texto da entrega (PR e corpo do merge), chamado pelo código.
const ENTREGA = ["pr-writer"];

const skillsDoRepo = (): Set<string> =>
  new Set(
    [...new Bun.Glob("*/SKILL.md").scanSync(join(REPO, ".ai", "skills"))].map((p) =>
      p.slice(0, p.indexOf("/")),
    ),
  );

/** Nomes de ferramenta registrados em `src/` (`name: "<ferramenta>"`). */
function ferramentasRegistradas(): Set<string> {
  const out = new Set<string>();
  for (const rel of new Bun.Glob("**/*.ts").scanSync(join(REPO, "src"))) {
    const src = readFileSync(join(REPO, "src", rel), "utf8");
    for (const m of src.matchAll(/name: "([a-z_]+)"/g)) if (m[1]) out.add(m[1]);
  }
  return out;
}

test("os 18 perfis carregam; juízes, papéis opcionais e o onboarder trazem output_schema", () => {
  const p = loadProfiles(AGENTS);
  expect(Object.keys(p).sort()).toEqual(
    [...REESCRITOS, ...JUIZES, ...OPCIONAIS, ...ONBOARDING, ...ENTREGA].sort(),
  );
  // pr-writer: só leitura, JSON {title, body} com título de até 72 caracteres e a skill eager
  expect(p["pr-writer"]?.outputSchema?.required).toEqual(["title", "body"]);
  expect(p["pr-writer"]?.tools.sort()).toEqual(["grep", "read_file"]);
  expect(p["pr-writer"]?.eagerSkills).toEqual(["escrita-de-pr"]);
  expect(p.manager?.eagerSkills).toContain("escrita-de-pr");
  // o onboarder devolve perguntas, portões, ADRs e a tarefa do esqueleto num JSON (ADR-0037)
  expect(p.onboarder?.outputSchema?.required).toEqual([
    "questions",
    "gates",
    "adrs",
    "scaffold_task",
    "summary_pt",
  ]);
  for (const n of [...JUIZES, ...OPCIONAIS]) {
    expect(p[n]?.outputSchema, n).toBeDefined();
    expect(p[n]?.outputSchema?.required, n).toContain("summary_pt");
  }
  // juízes e passes de revisão em outra família que a implementação (ADR-0013), sem cair nela
  // pelo fallback (ADR-0030)
  for (const n of [...JUIZES, "oracle", "security-reviewer", "silent-failure-hunter"]) {
    expect(p[n]?.model, n).toBe("gpt-5.6-terra");
    expect(p[n]?.avoidFamily, n).toBe("implementer");
  }
  expect(p.reviewer?.avoidFamily).toBe("implementer");
  for (const n of ["main", "implementer", "planner"]) expect(p[n]?.avoidFamily, n).toBeUndefined();
  // quem perderia o trabalho no limite entrega o relatório num turno final sem ferramentas (ADR-0031)
  for (const n of ["researcher", "implementer", "reader", ...JUIZES])
    expect(p[n]?.finalReport, n).toBe(true);
  expect(p.reviewer?.finalVerdict).toBe(true);
  // papéis que escrevem código no estilo do projeto usam o modelo padrão
  for (const n of ["test-engineer", "simplifier"]) expect(p[n]?.model, n).toBeNull();
  // só o selection-judge, entre os juízes, escreve (sondas) e nenhum julgador tem edit_file
  for (const n of [...JUIZES, "oracle", "security-reviewer", "silent-failure-hunter"])
    expect(p[n]?.tools, n).not.toContain("edit_file");
});

test("lintPrompts não acha nada nos perfis do repo", () => {
  const achados = lintPrompts(REPO).filter((f) => JSON.stringify(f).includes(".ai/agents/"));
  expect(achados).toEqual([]);
});

test("toda ferramenta do frontmatter existe no registry do hx", () => {
  const registradas = ferramentasRegistradas();
  for (const [nome, perfil] of Object.entries(loadProfiles(AGENTS)))
    for (const t of perfil.tools) expect(registradas.has(t), `${nome}: ${t}`).toBe(true);
});

test("toda skill que um perfil nomeia existe em .ai/skills (as condicionais só com <available_skills>)", async () => {
  const skills = skillsDoRepo();
  const perfis = loadProfiles(AGENTS);
  const workers = Object.keys(await loadWorkerPolicies(REPO));
  // tokens com hífen que não são skill: portões dos workflows, classe de achado, workers
  const naoSkill = new Set(["escopo-docs", "wiki-regressao", "prompt-injection", ...workers]);
  // ADR-0033: as skills novas estão no repo; nenhuma nomeada fica condicional ao catálogo
  const condicionais = new Set<string>();

  for (const [nome, perfil] of Object.entries(perfis)) {
    for (const s of perfil.eagerSkills) expect(skills.has(s), `${nome}: eager ${s}`).toBe(true);
    // ADR-0033: o catálogo filtrado (`skills:`) só nomeia skills que existem
    for (const s of perfil.skills ?? []) expect(skills.has(s), `${nome}: skills ${s}`).toBe(true);
    const corpo = perfil.systemPrompt.replace(/\s+/g, " ");
    for (const m of corpo.matchAll(/skill_open ([a-z][a-z-]*)/g)) {
      const s = m[1] ?? "";
      if (s === "a" || s === "another") continue; // "skill_open a skill" em prosa
      expect(skills.has(s), `${nome}: skill_open ${s}`).toBe(true);
    }
    const frases = corpo.split(/\.\s+/);
    for (const m of corpo.matchAll(/`([a-z][a-z0-9]*-[a-z0-9-]*)`/g)) {
      const t = m[1] ?? "";
      if (naoSkill.has(t) || t in perfis) continue;
      if (condicionais.has(t)) {
        const frase = frases.find((f) => f.includes(`\`${t}\``)) ?? "";
        expect(frase, `${nome}: ${t} sem condição`).toContain("<available_skills>");
        continue;
      }
      expect(skills.has(t), `${nome}: skill ${t}`).toBe(true);
    }
  }
});

test("perfis novos ficam abaixo do corte do catálogo e do limite sem sumário", () => {
  for (const n of [...JUIZES, ...OPCIONAIS, ...ONBOARDING]) {
    const raw = readFileSync(join(AGENTS, `${n}.md`), "utf8");
    const { meta } = parseFrontmatter(raw);
    expect((meta.description ?? "").length, n).toBeLessThanOrEqual(400);
    expect(meta.description, n).toContain("Use when");
  }
});

test("J3: todo perfil delegável de texto livre fecha com a linha de status que o delegate lê", () => {
  const profiles = loadProfiles(AGENTS);
  for (const [n, p] of Object.entries(profiles)) {
    // `main` não é delegável; quem tem `output_schema` devolve JSON com o próprio veredito, e o
    // reviewer abre com `APPROVED`/`REJECTED` (tokens de protocolo de `.ai/PROMPTING.md`)
    if (n === "main" || p.outputSchema || n === "reviewer") continue;
    const output = p.systemPrompt.slice(p.systemPrompt.indexOf("## Output"));
    expect(output, n).toContain("first line");
    for (const s of REPORT_STATUSES) expect(output, `${n}: ${s}`).toContain(`- \`${s}\`:`);
  }
});

test("todo perfil menos o main aparece no catálogo do delegate, sem código novo", () => {
  const profiles = loadProfiles(AGENTS);
  const [delegate] = subagentTools({
    llm: { defaultModel: "m", complete: async () => ({}) } as never,
    log: new EventLog(mkdtempSync(join(tmpdir(), "hx-perfis-")), { echo: false }),
    spend: new Spend(),
    budget: defaultBudget(),
    depth: 0,
    profiles,
    toolRegistry: new ToolRegistry(),
    skillsTools: [],
  });
  const listados = [...(delegate?.description ?? "").matchAll(/^- ([a-z-]+): /gm)].map((m) => m[1]);
  expect(listados.sort()).toEqual(
    Object.keys(profiles)
      .filter((n) => n !== "main")
      .sort(),
  );
});

test("K2-K4/K9: cortes medidos nos perfis (delegate, skill_open, grep/find_files, notas de LSP)", () => {
  const p = loadProfiles(AGENTS);
  // K2: o main delegou em 1 de 89 instâncias; o schema do delegate custava ~2,5k tokens
  expect(p.main?.tools).not.toContain("delegate");
  expect(p.main?.systemPrompt).not.toContain("delegate");
  // K3: main e manager nunca abriram skill: sem skill_open, sem catálogo (ADR-0033)
  for (const n of ["main", "manager"]) {
    expect(p[n]?.tools, n).not.toContain("skill_open");
    expect(p[n]?.systemPrompt, n).not.toContain("skill_open");
    expect(p[n]?.systemPrompt, n).not.toContain("<available_skills>");
  }
  for (const n of ["planner", "researcher", "curator"])
    expect(p[n]?.tools, n).toContain("skill_open");
  expect(p.researcher?.systemPrompt).not.toContain("another catalog skill");
  // K4: o reader só usa run_command e read_file
  expect(p.reader?.tools).not.toContain("grep");
  expect(p.reader?.tools).not.toContain("find_files");
  expect(p.reader?.systemPrompt).not.toContain("60 hits");
  // K9: lsp_* fora do schema quando não há servidor; fallback de skill que já é eager; desfechos internos
  for (const n of ["main", "implementer", "reader", "proposal-arbiter", "selection-judge"]) {
    expect(p[n]?.systemPrompt, n).not.toMatch(
      /only when (a language server|listed|the project has)/,
    );
  }
  expect(p.implementer?.systemPrompt).not.toContain("skill_open tdd");
  expect(p.manager?.systemPrompt).not.toContain("halted_");
});
