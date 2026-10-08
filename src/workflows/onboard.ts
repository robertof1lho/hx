// Workflow `onboard` (ADR-0037): as etapas autônomas do `hx onboard`. A entrevista com a pessoa
// fica na CLI, entre dois runs; aqui cada etapa é um run comum, com trace, orçamento e revert.
//   survey     (projeto existente) SURVEY → CHECK ↺ → DONE: AGENTS.md + página de estado atual
//   questions  (projeto novo)      QUESTIONS → DONE: só as perguntas, nada escrito
//   foundation (projeto novo)      FOUNDATION → CHECK ↺ → DONE: visão (SPEC), ADRs de pilha,
//                                  AGENTS.md e a tarefa do esqueleto
// Os portões candidatos voltam no JSON; quem os roda e grava no config é a CLI (onboard-setup.ts).
// O onboarder devolve um JSON (`output_schema`); o harness grava o que é protegido (ADRs)
// e decide por código se a etapa está completa.
// decisão: ADR-0037
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { taskBlock } from "../prompts/run-context.ts";
import { ValidationReport } from "../validation/gates.ts";
import { type ProposedAdr, writeProposedAdr } from "../wiki/proposed-adr.ts";
import { loadTemplate, nextNumber } from "../wiki/scaffold.ts";
import { checkSpecComplete } from "../wiki/spec-check.ts";
import { agentOutcome } from "./implement.ts";
import type { Ctx, PhaseResult, Workflow } from "./types.ts";
import { prepareWikiValidation, wikiCloseout, wikiRunOf, withWikiGate } from "./wiki.ts";

export type OnboardStage = "survey" | "questions" | "foundation";

/** Página de estado atual que o survey escreve (caminho fixo: a CLI e o CHECK a conferem). */
export const STATE_PAGE = "docs/concepts/estado-atual-do-projeto.md";
/** Tarefa TAREFA do esqueleto, gravada pelo harness no fim do `foundation`. */
export const SCAFFOLD_TASK = ".ai/onboard/scaffold-task.md";
/** Saída do onboarder gravada no diretório do run; a CLI lê daqui. */
export const ONBOARD_OUTPUT = "onboard.json";

export interface OnboardQuestion {
  text: string;
  default: string;
}
export interface OnboardGate {
  name: string;
  cmd: string;
  verified: boolean;
}
export interface OnboardOutput {
  questions: OnboardQuestion[];
  gates: OnboardGate[];
  adrs: string[];
  scaffold_task: string;
  summary_pt: string;
}
/** O que a CLI lê em `<runDir>/onboard.json`. */
export interface OnboardRecord extends OnboardOutput {
  stage: OnboardStage;
  spec?: string;
  adrPaths?: string[];
  scaffoldTask?: string;
}

const MAX_QUESTIONS: Record<OnboardStage, [number, number]> = {
  survey: [3, 7],
  questions: [1, 8],
  foundation: [0, 99],
};
const TAREFA_HEADINGS = ["Goal", "Context", "Scope", "Criteria", "Done when", "Report"];
const INSPECT_COMMANDS = ["git log", "git ls-files", "git status", "git show"];

const schema = {
  type: "object",
  required: ["task", "stage"],
  properties: {
    task: { type: "string" },
    stage: { type: "string", enum: ["survey", "questions", "foundation"] },
  },
  additionalProperties: false,
};

const stageOf = (ctx: Pick<Ctx, "input">): OnboardStage => ctx.input.stage as OnboardStage;
const taskOf = (ctx: Pick<Ctx, "input">): string => String(ctx.input.task ?? "");

/** AGENTS.md ainda com linha `TODO` do template do `hx init`. */
export function agentsTodos(root: string): string[] {
  const path = join(root, "AGENTS.md");
  if (!existsSync(path)) return ["AGENTS.md does not exist"];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((l) => /^\s*(?:-\s*)?TODO\b/.test(l))
    .map((l) => `AGENTS.md still has a TODO line: "${l.trim().slice(0, 60)}"`);
}

/** Lê o JSON do onboarder (já validado contra o schema pelo `runStructured`). */
function parseOutput(text: string): OnboardOutput {
  return JSON.parse(text) as OnboardOutput;
}

// ---------- instruções (inglês: texto para modelo) ----------

const OUTPUT_RULE =
  'Finish with complete_task whose summary is the JSON your profile\'s output schema defines; fields this stage does not use are empty (`[]` or `""`).';

function surveyInstruction(root: string, request: string): string {
  const skeleton = loadTemplate(root, "CONCEPT");
  return [
    taskBlock(request),
    "",
    "Survey this existing project so the next agents start from facts, then prepare the onboarding interview. Follow the `wiki` skill for the page.",
    "1. Read the code, manifests, tests and `git log` with the read tools and `run_command` (only the inspection and test commands in <run_context>). Done when you can name the stack, the commands that build and test it, the top-level layout and the conventions the code follows, each with a file:line.",
    "2. Fill every `TODO` line in AGENTS.md with what you observed (what the project is, commands, one line per top-level source directory, conventions). Keep the rest of the file. Done when AGENTS.md has no line starting with TODO.",
    `3. Write the current-state page at \`${STATE_PAGE}\` (Brazilian Portuguese, frontmatter as in this skeleton, \`type: concept\`, \`status: rascunho\`): architecture, modules, how to run and test, and the risks or gaps you found, every claim with a file:line. Done when the file exists and no skeleton text is left.`,
    "```markdown",
    skeleton.trimEnd(),
    "```",
    "4. Put in `gates` the commands that check this project (tests, type check, lint), as the project runs them. The harness runs each one once and configures those that run; set `verified` true only for a command you ran here that exited 0. Done when every check command you found is listed.",
    "5. Write 3 to 7 short questions in plain Brazilian Portuguese about what the person wants to do next (goals, priorities, constraints), each informed by what you found, each with a proposed `default` answer. The first question asks what to do first: its answer becomes the first task. Plain means no jargon (gate, workflow, fallback, spec) unless the same sentence explains it. Done when each question names something concrete from the survey.",
    OUTPUT_RULE,
  ].join("\n");
}

function questionsInstruction(request: string): string {
  return [
    taskBlock(request),
    "",
    "The person described in <task> a project to build from zero; the directory is empty apart from the hx files. Follow the `projeto-do-zero` skill, interview step. Write nothing to disk in this stage.",
    "1. List what the description already answers among: product goal, users, core features of a first version, preferred stack, constraints (budget, deadline, compliance, hosting), deploy target. Done when each topic is marked answered or open.",
    "2. Write at most 8 short questions in plain Brazilian Portuguese (no jargon unless the same sentence explains it), one per open topic, each with a proposed `default` the person can accept by leaving the answer empty (a mainstream, boring choice that fits the description). Done when every open topic has a question and no answered topic is asked again.",
    OUTPUT_RULE,
  ].join("\n");
}

interface Reserved {
  spec: string;
  adr: string;
}

function reserve(ctx: Ctx): Reserved {
  const saved = ctx.state.data.onboardReserved as Reserved | undefined;
  if (saved) return saved;
  const root = ctx.cfg.projectRoot;
  const r = { spec: nextNumber(root, "spec"), adr: nextNumber(root, "adr") };
  ctx.state.data.onboardReserved = r;
  return r;
}

function foundationInstruction(root: string, request: string, r: Reserved): string {
  const today = new Date().toISOString().slice(0, 10);
  const fill = (text: string, n: string) =>
    text.replaceAll("{{NUMBER}}", n).replaceAll("{{DATE}}", today);
  return [
    taskBlock(request),
    "",
    "<task> holds the person's description of a new project and their interview answers (an empty answer means: take the proposed default). Lay the project's foundation following the `projeto-do-zero` skill, foundation step. No code yet: the scaffold runs later as a normal implement run.",
    `1. Write the vision as \`docs/spec/SPEC-${r.spec}-<title-slug>.md\` (number reserved; Brazilian Portuguese) from this skeleton: product goal, users, the first-version features as acceptance criteria (\`| # | Critério | Como se verifica |\`), out of scope and risks. Keep \`proposta\`. Done when every section is filled and every criterion has its \`Como se verifica\`.`,
    "```markdown",
    fill(loadTemplate(root, "SPEC"), r.spec).trimEnd(),
    "```",
    `2. Put one ADR per stack choice (language and runtime, framework, test tool, deploy target) in \`adrs\`, each the full markdown of this skeleton in Brazilian Portuguese, numbered from ADR-${r.adr} upward in order, status \`proposta\`. docs/adr/ is protected: the harness writes them. The SPEC cites them by those numbers. Done when each choice has its ADR with the alternatives considered.`,
    "```markdown",
    fill(loadTemplate(root, "ADR"), r.adr).trimEnd(),
    "```",
    "3. Fill every `TODO` line in AGENTS.md for the chosen stack (what the project is, commands, planned top-level directories, conventions). Done when AGENTS.md has no line starting with TODO.",
    "4. Put in `gates` the commands that define done for this stack (tests, types, lint), `verified: false` since nothing exists yet. The harness configures them once the scaffold exists. Done when the scaffold below can make every gate pass.",
    "5. Put in `scaffold_task` a task in the `docs/templates/TAREFA.md` shape, fully in English (`## Goal`, `## Context`, `## Scope`, `## Criteria` with `| # | Criterion | How to verify |`, `## Done when`, `## Report`): create the minimal project skeleton for the chosen stack, with one passing test, so that every gate above passes. Context cites the SPEC and ADR paths. Done when every criterion names a command or a file to check.",
    OUTPUT_RULE,
  ].join("\n");
}

// ---------- verificação determinística ----------

function questionIssues(stage: OnboardStage, out: OnboardOutput): string[] {
  const [min, max] = MAX_QUESTIONS[stage];
  const n = out.questions.filter((q) => q.text.trim() !== "").length;
  return n < min || n > max
    ? [`questions: ${n} given, this stage needs between ${min} and ${max}`]
    : [];
}

function statePageIssues(root: string): string[] {
  const path = join(root, STATE_PAGE);
  if (!existsSync(path)) return [`${STATE_PAGE} does not exist`];
  const text = readFileSync(path, "utf8");
  const issues: string[] = [];
  if (!/^type:\s*concept\s*$/m.test(text))
    issues.push(`${STATE_PAGE}: frontmatter lacks type: concept`);
  if (text.includes("{{TITLE}}") || text.includes("Síntese compilada a partir das fontes"))
    issues.push(`${STATE_PAGE} still contains skeleton text`);
  return issues;
}

function tarefaIssues(task: string): string[] {
  const missing = TAREFA_HEADINGS.filter((h) => !new RegExp(`^##\\s+${h}\\s*$`, "m").test(task));
  return missing.length ? [`scaffold_task lacks the headings: ${missing.join(", ")}`] : [];
}

const ADR_H1 = /^#\s*ADR-\d{4}\s*[:—–-]\s*(.+?)\s*$/;

/** Grava os ADRs do JSON nos números reservados; recusa vira pendência do CHECK. */
function deliverAdrs(ctx: Ctx, out: OnboardOutput, base: string): string[] {
  const root = ctx.cfg.projectRoot;
  const owned = (ctx.state.data.onboardAdrs as string[] | undefined) ?? [];
  const paths: string[] = [];
  const issues: string[] = [];
  out.adrs.forEach((text, i) => {
    const number = String(Number(base) + i).padStart(4, "0");
    const title = ADR_H1.exec(text.trim().split("\n", 1)[0] ?? "")?.[1];
    if (!title) {
      issues.push(`adrs[${i}] does not start with "# ADR-${number}: <title>"`);
      return;
    }
    const adr: ProposedAdr = { title, text: text.trim() };
    const r = writeProposedAdr(root, number, adr, owned[i]);
    if (r.kind === "written") paths.push(r.path);
    else if (r.kind === "refused") issues.push(`ADR-${number} not written: ${r.reason}`);
  });
  ctx.state.data.onboardAdrs = paths;
  if (paths.length) ctx.log.emit("onboard_adrs", { paths });
  return issues;
}

function record(ctx: Ctx, rec: OnboardRecord): void {
  writeFileSync(join(ctx.runDir, ONBOARD_OUTPUT), JSON.stringify(rec, null, 2));
}

/** Volta à fase de trabalho com as pendências como handoff, até o teto de correções. */
function retry(ctx: Ctx, issues: string[]): PhaseResult {
  if (ctx.state.correctionLoops >= ctx.budget.maxCorrectionLoops) {
    return { ok: false, reason: "halted_max_corrections", output: issues.join("\n") };
  }
  ctx.state.correctionLoops += 1;
  ctx.state.data.onboardHandoff = `The onboarding check failed; fix each item and finish again with the full JSON:\n- ${issues.join("\n- ")}`;
  return { ok: false, reason: "retry", output: issues.join("\n") };
}

async function runOnboarder(
  ctx: Ctx,
  instruction: string,
  writePaths: string[],
  commands?: string[],
): Promise<PhaseResult> {
  const handoff = ctx.state.data.onboardHandoff as string | undefined;
  ctx.state.data.onboardHandoff = undefined;
  const result = await ctx.agent("onboarder", instruction, {
    writePaths,
    ...(commands ? { commands } : {}),
    ...(handoff ? { handoff } : {}),
  });
  const outcome = agentOutcome(result);
  if (!outcome.ok) return outcome;
  ctx.state.data.onboardOutput = parseOutput(result.output);
  return { ok: true, reason: result.reason, output: result.output };
}

export const onboardWorkflow: Workflow = {
  name: "onboard",
  describe:
    "Onboarding do hx onboard: levanta o estado de um projeto existente ou funda um projeto novo (visão, ADRs de pilha, AGENTS.md, portões). A entrevista fica na CLI.",
  input: schema,
  profiles: ["onboarder"],
  initial: "SURVEY",
  entry(input) {
    if (input.stage === "questions") return "QUESTIONS";
    if (input.stage === "foundation") return "FOUNDATION";
    return "SURVEY";
  },
  phases: {
    SURVEY: {
      async run(ctx) {
        if (!wikiRunOf(ctx)) return { ok: false, reason: "wiki_inativa" };
        const commands = [
          ...new Set([
            ...ctx.cfg.gates.filter((g) => g.enabled !== false).map((g) => g.cmd),
            ...INSPECT_COMMANDS,
          ]),
        ];
        return runOnboarder(
          ctx,
          surveyInstruction(ctx.cfg.projectRoot, taskOf(ctx)),
          ["AGENTS.md", "docs/concepts/**"],
          commands,
        );
      },
      next: (r) => (r.ok ? "CHECK" : "FAIL"),
    },
    QUESTIONS: {
      async run(ctx) {
        const r = await runOnboarder(ctx, questionsInstruction(taskOf(ctx)), []);
        if (!r.ok) return r;
        const out = ctx.state.data.onboardOutput as OnboardOutput;
        const issues = questionIssues("questions", out);
        if (issues.length) return { ok: false, reason: "sem_perguntas", output: issues.join("\n") };
        record(ctx, { ...out, stage: "questions" });
        return { ok: true, reason: "completed" };
      },
      next: (r) => (r.ok ? "DONE" : "FAIL"),
    },
    FOUNDATION: {
      async run(ctx) {
        if (!wikiRunOf(ctx)) return { ok: false, reason: "wiki_inativa" };
        const root = ctx.cfg.projectRoot;
        const r = reserve(ctx);
        return runOnboarder(ctx, foundationInstruction(root, taskOf(ctx), r), [
          "AGENTS.md",
          ".ai/CONTEXT.md",
          "docs/spec/**",
          "docs/concepts/**",
        ]);
      },
      next: (r) => (r.ok ? "CHECK" : "FAIL"),
    },
    CHECK: {
      async run(ctx) {
        const root = ctx.cfg.projectRoot;
        const stage = stageOf(ctx);
        const out = ctx.state.data.onboardOutput as OnboardOutput;
        const issues = [...agentsTodos(root), ...questionIssues(stage, out)];
        let spec: string | undefined;
        if (stage === "survey") {
          issues.push(...statePageIssues(root));
        } else {
          const r = reserve(ctx);
          spec = `SPEC-${r.spec}`;
          issues.push(...deliverAdrs(ctx, out, r.adr));
          if (!out.adrs.length) issues.push("adrs: no stack ADR given");
          if (!out.gates.length) issues.push("gates: no gate given");
          issues.push(...checkSpecComplete(root, spec).map((i) => `${spec}: ${i}`));
          issues.push(...tarefaIssues(out.scaffold_task));
        }
        prepareWikiValidation(ctx);
        const wiki = await withWikiGate(ctx, new ValidationReport([]));
        for (const g of wiki.results.filter((g) => !g.passed)) issues.push(g.output);
        ctx.log.emit("validation", { summary: issues.join("; ") || "ok", passed: !issues.length });
        if (issues.length) return retry(ctx, issues);

        const rec: OnboardRecord = { ...out, stage };
        if (stage === "foundation") {
          rec.spec = spec;
          rec.adrPaths = (ctx.state.data.onboardAdrs as string[] | undefined) ?? [];
          const taskPath = join(root, SCAFFOLD_TASK);
          mkdirSync(dirname(taskPath), { recursive: true });
          writeFileSync(taskPath, `${out.scaffold_task.trim()}\n`);
          rec.scaffoldTask = SCAFFOLD_TASK;
        }
        record(ctx, rec);
        wikiCloseout(ctx);
        return { ok: true, reason: "passed" };
      },
      next(result, st) {
        if (result.ok) return "DONE";
        if (result.reason !== "retry") return "FAIL";
        return st.data.onboardReserved ? "FOUNDATION" : "SURVEY";
      },
    },
  },
};
