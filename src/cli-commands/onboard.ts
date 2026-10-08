// hx onboard [--mode existing|new] [--answers <arquivo>] [--gates] — ADR-0037. Roda logo depois
// do `hx init`: detecta se o hx entrou num projeto em andamento ou num diretório vazio e conduz a
// pessoa. A entrevista mora aqui (perguntas no terminal, respostas do stdin ou de --answers);
// cada etapa autônoma é um run comum do workflow `onboard` (ou `spec`), com trace e revert. O
// harness confere o modelo e configura os portões sozinho (onboard-setup.ts); a pessoa não edita
// o `.hx/config.toml`.
//   existente: modelo → survey → portões → entrevista → `spec` com o backlog → primeira tarefa
//   novo:      modelo → descrição → questions → entrevista → foundation (visão, ADRs, AGENTS.md)
//              → esqueleto como primeira tarefa → portões depois do esqueleto
// O fim oferece o primeiro run ("Começo agora?"); não, ou sem TTY e sem confirmação, imprime o
// comando exato.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Config } from "../config/index.ts";
import type { RunSummary } from "../orchestrator/types.ts";
import { loadDocs } from "../wiki/docs.ts";
import { sections, tableRows } from "../wiki/spec-check.ts";
import {
  ONBOARD_OUTPUT,
  type OnboardQuestion,
  type OnboardRecord,
  type OnboardStage,
  STATE_PAGE,
} from "../workflows/onboard.ts";
import { type Asker, fileAsker, stdinAsker } from "./asker.ts";
import {
  type CommandRunner,
  type GateCandidate,
  type GateSetup,
  type ModelProbe,
  configureGates,
  findWorkingModel,
  gateSummary,
  projectRunner,
  writeMainModel,
} from "./onboard-setup.ts";
import { detectStack } from "./project-template.ts";
import { applyStackPreset } from "./stack-setup.ts";

export type OnboardMode = "existing" | "new";

/** O que o `hx init` cria (ou o operador já tinha e não é código): não conta como projeto. */
const HX_OWNED = new Set([
  ".hx",
  ".hx.lock",
  ".ai",
  ".ai-jail",
  "docs",
  "AGENTS.md",
  "CLAUDE.md",
  "experiments",
  "config.toml",
  ".gitignore",
  ".gitattributes",
  ".env",
  ".git",
  "node_modules",
]);
const NOT_CODE = /^(readme|license|licence|copying|changelog)(\.[a-z0-9]+)?$/i;

function counts(path: string): boolean {
  const top = path.split("/")[0] ?? "";
  return top !== "" && !HX_OWNED.has(top) && !NOT_CODE.test(top) && !top.startsWith(".");
}

export interface ModeDetection {
  mode: OnboardMode;
  /** Por que, em pt-BR: arquivos de código e/ou commits além do init. */
  evidence: string[];
}

/**
 * Projeto "existente" = tem arquivo fora dos do hx (`.hx/`, `.ai/`, `docs/`, AGENTS.md…) ou
 * histórico git com commit que tocou algo fora deles. README/LICENSE e dotfiles não contam.
 */
export function detectOnboardMode(root: string): ModeDetection {
  const evidence: string[] = [];
  const files = readdirSync(root).filter(counts).sort();
  if (files.length) {
    const shown = files.slice(0, 5).join(", ");
    evidence.push(
      `arquivos de projeto: ${shown}${files.length > 5 ? ` (+${files.length - 5})` : ""}`,
    );
  }
  const commits = foreignCommits(root);
  if (commits > 0) evidence.push(`${commits} commit(s) com arquivos além dos do hx init`);
  return { mode: evidence.length ? "existing" : "new", evidence };
}

/** Commits que tocaram algum caminho fora dos do hx; 0 sem git ou sem commits. */
function foreignCommits(root: string): number {
  let out: string;
  try {
    const r = Bun.spawnSync(["git", "log", "--name-only", "--format=%x00%H"], {
      cwd: root,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (r.exitCode !== 0) return 0;
    out = r.stdout.toString();
  } catch {
    return 0;
  }
  return out
    .split("\0")
    .slice(1)
    .filter((block) =>
      block
        .split("\n")
        .slice(1)
        .some((p) => p.trim() && counts(p.trim())),
    ).length;
}

// ---------- entrevista ----------

export interface QA {
  question: string;
  default: string;
  answer: string;
}

async function interview(
  questions: OnboardQuestion[],
  asker: Asker,
  print: (s: string) => void,
): Promise<QA[]> {
  const out: QA[] = [];
  print(`\n💬 ${questions.length} pergunta(s). Enter vazio aceita a sugestão entre parênteses.`);
  for (const [i, q] of questions.entries()) {
    print(`\n${i + 1}. ${q.text}${q.default ? `\n   (sugestão: ${q.default})` : ""}`);
    const answer = (await asker.ask("> ")).trim();
    print(`   → ${answer || `(sugestão) ${q.default}`}`);
    out.push({ question: q.text, default: q.default, answer });
  }
  return out;
}

const answerOf = (x: QA): string => x.answer || x.default;

/** As respostas como texto para o modelo (inglês; perguntas e respostas ficam como vieram). */
export function qaBlock(qa: QA[]): string {
  return qa
    .map(
      (x, i) =>
        `${i + 1}. Q: ${x.question}\n   A: ${x.answer || `(empty - take the default) ${x.default}`}`,
    )
    .join("\n");
}

export function backlogTask(qa: QA[]): string {
  return `## Goal
Turn the person's onboarding answers into one SPEC (status \`proposta\`) for the first thing they want to build or change in this project (the answer to the first question), with the rest of their wishes as a backlog.

## Context
- Current state of the project: \`${STATE_PAGE}\` (written by the onboarding survey) and \`AGENTS.md\`.
- Onboarding interview (asked in Brazilian Portuguese; answers verbatim):
${qaBlock(qa)
  .split("\n")
  .map((l) => `  ${l}`)
  .join("\n")}

## Scope
- Change: one new SPEC under docs/spec/ (and an ADR only for a decision expensive to reverse).
- Read: the whole repository and the wiki.
- Keep: code, AGENTS.md and \`${STATE_PAGE}\`.

## Criteria
| # | Criterion | How to verify |
|---|---|---|
| C1 | The SPEC's Problem is the person's first priority from the answers, with file:line evidence from the code or the state page | read the SPEC's Problem section |
| C2 | Every other wish in the answers is a numbered backlog item under Out of scope, in the priority order the person gave | read the SPEC's Out of scope section |
| C3 | Each constraint in the answers is a decision or a risk in the SPEC | read Decisions and Risks |

## Done when
The \`spec-completa\` and \`wiki-regressao\` gates are green.

## Report
As your profile's Output.`;
}

function foundationTaskText(description: string, qa: QA[]): string {
  return `Project description (from the person, verbatim):\n${description}\n\nInterview:\n${qaBlock(qa)}`;
}

// ---------- primeira tarefa ----------

/** Tarefa TAREFA da primeira entrega do projeto existente (grava o hx onboard). */
export const FIRST_TASK = ".ai/onboard/first-task.md";
/** Portões candidatos do projeto novo, guardados até o esqueleto existir. */
export const PENDING_GATES = ".ai/onboard/gates.json";
/** Acima disto, a primeira tarefa vai para o modo com gerente (`--agentic`). */
export const AGENTIC_FROM_CRITERIA = 6;

export interface FirstTask {
  /** Uma linha em pt-BR. */
  summary: string;
  /** Caminho da tarefa completa (TAREFA). */
  path: string;
  spec?: string;
  agentic: boolean;
  criteria: number;
}

/** Linhas da tabela de critérios (sem cabeçalho) de um texto markdown. */
function criteriaRows(markdown: string): string[][] {
  const secs = sections(markdown);
  const key = [...secs.keys()].find((k) => k.includes("criterios") || k.includes("criteria"));
  return key ? tableRows(secs.get(key) ?? "").slice(1) : [];
}

/** Monta a primeira tarefa a partir da SPEC do backlog e da 1ª resposta. */
export function firstTaskFromSpec(root: string, specId: string, qa: QA[]): FirstTask | null {
  const doc = loadDocs(root).find((d) => d.kind === "spec" && d.id === specId);
  if (!doc) return null;
  const rows = criteriaRows(doc.body).filter((r) => r[1] && r[2]);
  const summary = qa[0] ? answerOf(qa[0]) : (doc.title ?? specId);
  const agentic = rows.length >= AGENTIC_FROM_CRITERIA;
  const text = `## Goal
Deliver the person's first priority, specified in ${specId}: ${summary}.

## Context
- Spec: \`${doc.path}\` (its criteria rows are copied below).
- Current state of the project: \`${STATE_PAGE}\`.

## Scope
- Change: the source and test files the criteria need.
- Read: the whole repository and the wiki.
- Keep: docs/adr/ and the wiki pages other than ${specId}.

## Criteria
| # | Criterion | How to verify |
|---|---|---|
${rows.map((r) => `| ${r[0] ?? ""} | ${r[1]} | ${r[2]} |`).join("\n")}${agentic ? "" : `\n| W1 | ${specId} leaves 'proposta' with evidence | wiki-regressao gate green |`}

## Done when
Every criterion has evidence and every gate is green.

## Report
Criterion → state → evidence table; files changed; assumptions.
`;
  writeAt(root, FIRST_TASK, text);
  return {
    summary,
    path: FIRST_TASK,
    ...(agentic ? {} : { spec: specId }),
    agentic,
    criteria: rows.length,
  };
}

function writeAt(root: string, rel: string, text: string): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
}

/** O comando que a pessoa roda depois, exato. */
export function runCommandLine(t: FirstTask): string {
  const flags = t.agentic ? "--agentic " : t.spec ? `--spec ${t.spec} ` : "";
  return `hx run ${flags}"$(cat ${t.path})"`;
}

function flowLine(t: FirstTask): string {
  return t.agentic
    ? `Como são ${t.criteria} partes, vou usar o modo com gerente: um agente divide o trabalho entre outros e confere tudo no fim.`
    : "Vou usar o fluxo simples: um agente implementa, o hx roda os portões e um revisor independente lê o resultado.";
}

// ---------- comando ----------

/** O que o `hx onboard` precisa do orquestrador; nos testes, um com LLM falso. */
export interface OnboardRunner {
  run(
    task: string,
    opts: { workflow: string; input?: Record<string, unknown> },
  ): Promise<RunSummary>;
}

export interface StartRequest {
  task: string;
  agentic: boolean;
  spec?: string;
}

export interface OnboardDeps {
  /** Um orquestrador novo por run (cada um tem o seu runId). */
  runner(): Promise<OnboardRunner>;
  asker?: Asker;
  print?: (s: string) => void;
  /** Depois de cada run (ex.: esperar a memória e os exporters). */
  afterRun?: () => Promise<void>;
  /** Roda um comando candidato a portão; padrão: o backend do projeto. */
  runCommand?: CommandRunner;
  /** Chamada mínima a um modelo; ausente = sem checagem do modelo. */
  probeModel?: (model: string) => Promise<ModelProbe>;
  /** Modelos publicados pelo serviço de IA. */
  listModels?: () => Promise<string[]>;
  /** Começa o primeiro run de verdade ("Começo agora?"). */
  startRun?: (req: StartRequest) => Promise<{ outcome: string; runId?: string }>;
}

export interface OnboardOptions {
  mode?: OnboardMode;
  answersFile?: string;
  /** `--gates`: só (re)configura os portões. */
  gatesOnly?: boolean;
}

export function parseOnboardArgs(rest: string[]): OnboardOptions | string {
  const opts: OnboardOptions = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--mode") {
      const v = rest[++i];
      if (v !== "existing" && v !== "new") return "--mode aceita existing ou new";
      opts.mode = v;
    } else if (a === "--answers") {
      const v = rest[++i];
      if (!v) return "--answers espera um arquivo";
      opts.answersFile = v;
    } else if (a === "--gates") {
      opts.gatesOnly = true;
    } else if (a !== undefined) {
      return `argumento desconhecido: ${a}`;
    }
  }
  return opts;
}

function readRecord(summary: RunSummary): OnboardRecord | null {
  const path = join(summary.runDir, ONBOARD_OUTPUT);
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8")) as OnboardRecord;
}

interface Ctx {
  cfg: Config;
  root: string;
  deps: OnboardDeps;
  asker: Asker;
  print: (s: string) => void;
}

async function stage(
  c: Ctx,
  label: string,
  task: string,
  workflow: string,
  stageName?: OnboardStage,
): Promise<{ summary: RunSummary; rec: OnboardRecord | null } | null> {
  c.print(`\n▶ ${label}…`);
  const orch = await c.deps.runner();
  const summary = await orch.run(task, {
    workflow,
    ...(stageName ? { input: { stage: stageName } } : {}),
  });
  await c.deps.afterRun?.();
  if (summary.outcome !== "completed") {
    c.print(
      `✗ ${label}: não terminou (${summary.outcome}${summary.error ? `: ${summary.error}` : ""}). O registro está em .ai/runs/${summary.runId}/; para continuar de onde parou: hx resume ${summary.runId}`,
    );
    return null;
  }
  c.print("  ✓ pronto");
  return { summary, rec: readRecord(summary) };
}

const specIds = (root: string): string[] =>
  loadDocs(root)
    .filter((d) => d.kind === "spec" && d.id)
    .map((d) => d.id as string);

/**
 * Confere se o modelo principal responde; se não, oferece (uma pergunta) um que responde e grava.
 * Devolve false quando não há como seguir.
 */
async function checkModel(c: Ctx): Promise<boolean> {
  const probe = c.deps.probeModel;
  if (!probe) return true;
  const models = c.cfg.models as Record<string, string>;
  const current = models.main ?? DEFAULT_MAIN_MODEL;
  const r = await probe(current);
  if (r.ok) return true;
  if (r.kind === "fatal") {
    c.print(
      `✗ ${r.reason[0]?.toUpperCase()}${r.reason.slice(1)}. Rode \`hx doctor\` para ver o que falta.`,
    );
    return false;
  }
  c.print(`⚠ O modelo de IA configurado (${current}) ${r.reason}.`);
  const alt = await findWorkingModel(current, (await c.deps.listModels?.()) ?? [], probe);
  if (!alt) {
    c.print("  Nenhum outro modelo do serviço respondeu. Rode `hx doctor` para ver o que falta.");
    return false;
  }
  const yes = await c.asker.confirm(
    "model",
    `  O modelo ${alt} está respondendo. Quer que eu passe a usar ele? [S/n]`,
    true,
  );
  if (!yes) {
    c.print(
      "  Sem um modelo que responda, o hx não consegue continuar. Troque em .hx/config.toml ([models] main) e rode de novo.",
    );
    return false;
  }
  writeMainModel(c.root, alt);
  models.main = alt;
  c.print(`  ✓ Passei a usar ${alt} (gravado em .hx/config.toml).`);
  return true;
}

/** Modelo principal quando o config não declara `[models] main` (o padrão do LLMClient). */
const DEFAULT_MAIN_MODEL = "gpt-5.5";

function runnerOf(c: Ctx): CommandRunner {
  return c.deps.runCommand ?? projectRunner(c.cfg);
}

function configured(c: Ctx): string[] {
  return c.cfg.gates.filter((g) => g.enabled !== false).map((g) => g.cmd);
}

async function setupGates(c: Ctx, candidates: GateCandidate[]): Promise<GateSetup> {
  c.print("\n🔎 Testando os comandos de verificação do projeto…");
  const done = configured(c);
  const s = await configureGates(c.root, candidates, done, runnerOf(c));
  for (const l of gateSummary(s, done)) c.print(l);
  return s;
}

function savedGates(root: string): GateCandidate[] {
  const p = join(root, PENDING_GATES);
  if (!existsSync(p)) return [];
  try {
    return JSON.parse(readFileSync(p, "utf8")) as GateCandidate[];
  } catch {
    return [];
  }
}

/** Fluxo inteiro; devolve o código de saída. */
export async function onboardCommand(
  cfg: Config,
  opts: OnboardOptions,
  deps: OnboardDeps,
): Promise<number> {
  const print = deps.print ?? ((s: string) => console.log(s));
  const root = cfg.projectRoot;
  if (!existsSync(join(root, "docs", "index.md"))) {
    print("hx onboard: este projeto ainda não foi preparado. Rode `hx init` antes.");
    return 1;
  }
  const detected = detectOnboardMode(root);
  const mode = opts.mode ?? detected.mode;
  let asker = deps.asker;
  if (!asker && opts.answersFile) asker = fileAsker(readFileSync(opts.answersFile, "utf8"));
  asker ??= stdinAsker();
  const c: Ctx = { cfg, root, deps, asker, print };
  try {
    if (opts.gatesOnly) {
      await setupGates(c, [...detectStack(root).gates, ...savedGates(root)]);
      return 0;
    }
    const label = (m: OnboardMode) =>
      m === "existing" ? "projeto em andamento" : "projeto novo (começando do zero)";
    print(
      `🧭 Parece um ${label(detected.mode)}${detected.evidence.length ? ` — ${detected.evidence.join("; ")}` : " — só há os arquivos que o hx init criou"}.`,
    );
    if (opts.mode && opts.mode !== detected.mode)
      print(`   Seguindo como ${label(mode)}, como você pediu.`);
    else print(`   Se não for isso: hx onboard --mode ${mode === "existing" ? "new" : "existing"}`);
    if (!(await checkModel(c))) return 1;
    return mode === "existing" ? await existingFlow(c) : await newFlow(c);
  } finally {
    asker.close?.();
  }
}

/** "Começo agora?": sim começa o run; não imprime o comando exato. */
async function offerFirstRun(c: Ctx, t: FirstTask): Promise<{ code: number; started: boolean }> {
  c.print(`\n🎯 Primeira tarefa: ${t.summary}`);
  c.print(`   Tarefa completa em ${t.path}. ${flowLine(t)}`);
  const cmd = runCommandLine(t);
  const yes = c.deps.startRun
    ? await c.asker.confirm("start", "   Começo agora? [S/n]", true)
    : false;
  if (!yes || !c.deps.startRun) {
    c.print("\n   Quando quiser começar, rode:");
    c.print(`   ${cmd}`);
    return { code: 0, started: false };
  }
  const task = readFileSync(join(c.root, t.path), "utf8");
  c.print(`\n▶ Começando: ${cmd}`);
  const r = await c.deps.startRun({
    task,
    agentic: t.agentic,
    ...(t.spec ? { spec: t.spec } : {}),
  });
  if (r.outcome !== "completed") {
    c.print(
      `✗ A tarefa não terminou (${r.outcome}).${r.runId ? ` Para continuar de onde parou: hx resume ${r.runId}` : ""}`,
    );
    return { code: 1, started: true };
  }
  c.print("  ✓ Tarefa concluída.");
  return { code: 0, started: true };
}

async function existingFlow(c: Ctx): Promise<number> {
  const { root, print } = c;
  if (!existsSync(join(root, ".git"))) {
    print(
      "⚠ Este projeto não usa git. O hx precisa dele para saber o que mudou: rode `git init` e faça um commit antes.",
    );
  }
  const survey = await stage(
    c,
    "Lendo o projeto e documentando o estado atual",
    "Survey this project for hx onboarding: fill AGENTS.md, write the current-state page, list the check commands and the interview questions.",
    "onboard",
    "survey",
  );
  if (!survey?.rec) return 1;
  const rec = survey.rec;
  print(`  Instruções para os agentes em AGENTS.md; retrato do projeto em ${STATE_PAGE}`);
  if (rec.summary_pt) print(`  ${rec.summary_pt.replace(/\n/g, "\n  ")}`);
  await setupGates(c, [...detectStack(root).gates, ...rec.gates]);
  applyStackPreset(c.cfg, { gates: false, print }); // ADR-0038: allowlist e setup da pilha
  const qa = await interview(rec.questions, c.asker, print);
  const before = new Set(specIds(root));
  const backlog = await stage(
    c,
    "Transformando suas respostas num plano (especificação na wiki)",
    backlogTask(qa),
    "spec",
  );
  if (!backlog) return 1;
  const created = specIds(root).filter((id) => !before.has(id));
  print(
    `\n✅ Pronto: o plano está em ${created.join(", ") || "(nenhuma especificação nova)"} (docs/spec/), como proposta para você revisar.`,
  );
  const first = created[0] ? firstTaskFromSpec(root, created[0], qa) : null;
  if (!first) {
    print('   Próximo passo: hx run "<o que você quer fazer>"');
    return 0;
  }
  return (await offerFirstRun(c, first)).code;
}

async function newFlow(c: Ctx): Promise<number> {
  const { root, print, asker } = c;
  print("\n📝 Descreva em poucas palavras o que você quer construir:");
  const description = (asker.description ?? (await asker.ask("> "))).trim();
  if (description) print(`   → ${description}`);
  if (!description) {
    print(
      "hx onboard: sem uma descrição não há o que montar. Rode de novo e conte o que quer construir.",
    );
    return 1;
  }
  const questions = await stage(
    c,
    "Preparando algumas perguntas",
    `Project description (from the person, verbatim):\n${description}`,
    "onboard",
    "questions",
  );
  if (!questions?.rec) return 1;
  const qa = await interview(questions.rec.questions, asker, print);
  const foundation = await stage(
    c,
    "Montando a base do projeto: visão, escolhas de tecnologia e instruções para os agentes",
    foundationTaskText(description, qa),
    "onboard",
    "foundation",
  );
  if (!foundation?.rec) return 1;
  const rec = foundation.rec;
  writeAt(root, PENDING_GATES, `${JSON.stringify(rec.gates, null, 2)}\n`);
  print("\n✅ Base escrita (tudo como proposta, para você revisar):");
  print(`   Visão do produto: ${rec.spec ?? "?"} em docs/spec/`);
  print(
    `   Escolhas de tecnologia (decisões registradas): ${(rec.adrPaths ?? []).join(", ") || "(nenhuma)"}`,
  );
  print("   Instruções para os agentes: AGENTS.md");
  // ADR-0038: pilha reconhecida → portões, allowlist e setup já, para o esqueleto poder commitar.
  const preset = applyStackPreset(c.cfg, { print });
  const gates = preset ? null : await setupGates(c, rec.gates);
  if (gates && !gates.written.length)
    print(
      "   Os portões entram assim que o esqueleto do projeto existir (o hx configura sozinho).",
    );
  const taskPath = rec.scaffoldTask ?? ".ai/onboard/scaffold-task.md";
  const rows = criteriaRows(readFileSync(join(root, taskPath), "utf8")).length;
  const first: FirstTask = {
    summary: "criar o esqueleto do projeto (estrutura mínima com um teste passando)",
    path: taskPath,
    agentic: rows >= AGENTIC_FROM_CRITERIA,
    criteria: rows,
  };
  const run = await offerFirstRun(c, first);
  if (gates && !gates.written.length) {
    // O esqueleto rodou agora: os comandos candidatos já podem rodar.
    if (run.started && run.code === 0)
      await setupGates(c, [...detectStack(root).gates, ...savedGates(root)]);
    else
      print("   Depois do esqueleto, rode `hx onboard --gates` para o hx configurar os portões.");
  }
  return run.code;
}
