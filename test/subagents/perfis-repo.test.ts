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
import type { ToolSchema } from "../../src/kernel/llm.ts";
import { parseFrontmatter } from "../../src/skills/frontmatter.ts";
import { loadProfiles, profileTools } from "../../src/subagents/profiles.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import { REPORT_STATUSES, subagentTools } from "../../src/tools/subagent.ts";
import { teamTools } from "../../src/tools/team.ts";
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

// ADR-0037: roda as etapas do `hx onboard` (pela CLI: fica fora da lista de alvos do delegate).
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
  // tdd eager em quem escreve código de produção (decisão do operador, 2026-10-21): no hx eval
  // skills tdd k=3, Haiku 18/18 com × 16/18 sem (+11 pp); Sonnet 5.5 18/18 nos dois lados.
  expect(p.main?.eagerSkills).toContain("tdd");
  expect(p.implementer?.eagerSkills).toContain("tdd");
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

/** delegate e spawn_team como o run os monta (`tool-wiring`), sobre um registro com as demais
 * ferramentas dos perfis como stub, recortados por `profileTools` para um perfil. */
function schemasDoPerfil(nome: string): ToolSchema["function"][] {
  const profiles = loadProfiles(AGENTS);
  const log = new EventLog(mkdtempSync(join(tmpdir(), "hx-perfis-")), { echo: false });
  const reg = new ToolRegistry();
  const stubs = new Set(Object.values(profiles).flatMap((p) => p.tools));
  for (const n of ["delegate", "spawn_team"]) stubs.delete(n);
  for (const n of stubs)
    reg.add({ name: n, description: n, parameters: { type: "object" }, fn: async () => "" });
  for (const t of subagentTools({
    llm: { defaultModel: "m", complete: async () => ({}) } as never,
    log,
    spend: new Spend(),
    budget: defaultBudget(),
    depth: 0,
    profiles,
    toolRegistry: reg,
    skillsTools: [],
  }))
    reg.add(t);
  for (const t of teamTools({
    log,
    budget: defaultBudget(),
    depth: 0,
    profiles,
    toolRegistry: reg,
    skillsTools: [],
    runnerFactory: (() => ({})) as never,
    withEagerSkills: (p) => p,
    worktree: { repoRoot: REPO, toolsFor: () => reg },
    select: { runGates: async () => ({ passed: true, summary: "" }) },
  }))
    reg.add(t);
  const perfil = profiles[nome];
  if (!perfil) throw new Error(nome);
  return profileTools(reg, perfil)
    .schemas()
    .map((s) => s.function);
}

test("G1: alvos do delegate do manager são válidos, uma frase cada, sem chamador nem onboarder/main", () => {
  const profiles = loadProfiles(AGENTS);
  const schemas = schemasDoPerfil("manager");
  const delegate = schemas.find((s) => s.name === "delegate")?.description ?? "";
  const linhas = [...delegate.matchAll(/^- ([a-z-]+): (.*)$/gm)];
  // selection-judge: chamado pelo próprio spawn_team (select "best"), não escolhido pelo modelo
  const fora = ["main", "manager", "onboarder", "selection-judge"];
  expect(linhas.map((m) => m[1]).sort()).toEqual(
    Object.keys(profiles)
      .filter((n) => !fora.includes(n))
      .sort(),
  );
  for (const [, nome, frase] of linhas) {
    expect(frase?.length ?? 0, nome).toBeLessThanOrEqual(200);
    expect(frase, nome).not.toContain("Use when");
    expect(frase?.slice(0, -1), nome).not.toMatch(/[.!?]\s/);
  }
  // spawn_team remete à lista do delegate em vez de repeti-la
  const team = schemas.find((s) => s.name === "spawn_team")?.description ?? "";
  expect(team).not.toMatch(/^- [a-z-]+: /m);
  expect(team).toContain("the agents listed in the `delegate` description");
  // os alvos fora da lista continuam executáveis: o select "best" ainda acha o juiz
  expect(team).toContain('With select "best"');
});

test("G1: o main não recebe delegate nem spawn_team; todo perfil com spawn_team tem delegate", () => {
  const nomes = schemasDoPerfil("main").map((s) => s.name);
  expect(nomes).not.toContain("delegate");
  expect(nomes).not.toContain("spawn_team");
  // a descrição do spawn_team remete ao delegate: os dois chegam juntos ao modelo
  for (const [n, p] of Object.entries(loadProfiles(AGENTS)))
    if (p.tools.includes("spawn_team")) expect(p.tools, n).toContain("delegate");
});

test("G2: orquestracao-de-time não repete o manager e concorda com ele em worktree e commit", () => {
  const skill = readFileSync(
    join(REPO, ".ai", "skills", "orquestracao-de-time", "SKILL.md"),
    "utf8",
  );
  const manager = readFileSync(join(AGENTS, "manager.md"), "utf8").replace(/\s+/g, " ");
  // papel, tabela de ferramentas e passos ficam só no perfil
  expect(skill).not.toContain("| Tool |");
  expect(skill).not.toMatch(/^## \d\./m);
  expect(skill).not.toMatch(/You are the manager/);
  // worktree: só quando dois ou mais filhos escrevem — a regra vive no perfil, não na skill
  expect(manager).toContain('`isolation: "worktree"` when two or more of them write files');
  expect(skill).not.toMatch(/When children write code, pass/);
  // commit: o perfil confere `git status --porcelain` antes; a skill não tem passo de commit
  expect(manager).toContain("`git status --porcelain`");
  expect(skill).not.toMatch(/`commit` with a message/);
  // o que o perfil delega à skill continua nela
  for (const s of ["## Goal", "## Criteria", "CONFLICT:", "conflitos-de-merge", "about 30%"])
    expect(skill, s).toContain(s);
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
