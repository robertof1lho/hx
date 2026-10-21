import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import type { AgentResult } from "../kernel/loop.ts";
import {
  correctionHandoff,
  formatDiff,
  repoDiff,
  untrackedFiles,
  worktreeTree,
} from "../orchestrator/handoff.ts";
import { gateFailureFeedback } from "../orchestrator/handoff.ts";
import { type CriterionVerdict, isStrayFile, reReviewBlock } from "../prompts/review.ts";
import { taskBlock } from "../prompts/run-context.ts";
import { routedSkillsText } from "../skills/routing.ts";
import { validationFailureFields } from "../validation/gates.ts";
import { parseAgentSections } from "../wiki/feature.ts";
import {
  HALTED_NEEDS_AUTHORITY,
  authorityStop,
  blockedSection,
  collectBlocked,
  recordRound,
} from "./authority.ts";
import {
  HALTED_NO_PROGRESS,
  failingSection,
  lastLedgerLines,
  ledgerOf,
  ledgerSummary,
  nextReviewRound,
  progressDecision,
  recordReview,
  rejectedByLedger,
} from "./ledger.ts";
import {
  consultOracle,
  gatesWithRepro,
  reproBlock,
  reproduce,
  runReviewPasses,
  simplify,
  takeAdvisorBlock,
  wantsSimplify,
} from "./steps.ts";
import type { Ctx, Phase, PhaseResult, RunState, Workflow } from "./types.ts";
import {
  closesSpec,
  featureArchive,
  featureDocument,
  featureDraft,
  prepareWikiValidation,
  wikiCloseout,
  wikiReviewNote,
  withWikiGate,
} from "./wiki.ts";

const schema = {
  type: "object",
  required: ["task"],
  // `spec`: SPEC-NNNN a fechar ao implementar (ADR-0020). Opcional.
  // `plan`: SPEC-0013 Q36 — fase PLAN antes do IMPLEMENT (`hx run --plan`). Opcional.
  properties: { task: { type: "string" }, spec: { type: "string" }, plan: { type: "boolean" } },
  additionalProperties: false,
};

function task(ctx: Parameters<Workflow["phases"][string]["run"]>[0]): string {
  const value = ctx.input.task;
  if (typeof value !== "string") throw new Error("input.task deve ser string");
  return value;
}

/**
 * SPEC-0013 D2/Q01: só `completed` avança de IMPLEMENT/CORRECT. Parar sem concluir
 * (`max_iterations`, `exploration_limit`) é falta de progresso; `interrupted` é do
 * usuário; `budget_exceeded` segue como antes. `completed` sem escrita ("já cumpria")
 * continua indo a VALIDATE — os portões decidem.
 */
/**
 * Parar sem concluir. SPEC-0013 Q16.2 (`repetition_limit`) e Q17.2 (`truncated`)
 * entram aqui; `time_limit` (Q20.2) passa adiante como outcome próprio, classe `budget`.
 */
const NO_PROGRESS = new Set([
  "max_iterations",
  "exploration_limit",
  "repetition_limit",
  "truncated",
]);

export function agentOutcome(result: AgentResult): PhaseResult {
  if (result.ok) return { ok: true, reason: result.reason, output: result.output };
  const reason = NO_PROGRESS.has(result.reason)
    ? "halted_no_progress"
    : result.reason === "interrupted"
      ? "halted_user"
      : result.reason;
  return { ok: false, reason, output: result.output };
}

function readNotes(runDir: string): string | undefined {
  const path = join(runDir, "NOTES.md");
  try {
    return existsSync(path) ? readFileSync(path, "utf8") : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Por que o CORRECT existe (texto para o modelo): notas do revisor que reprovou ou o
 * relatório do primeiro portão que falhou. Vai no `<handoff>` com o diff e as notas.
 */
export function correctionFeedback(ctx: Ctx, what: "change" | "SPEC"): string {
  const report = ctx.state.data.validation as { feedback(): string } | undefined;
  const reviewNotes = ctx.state.data.reviewNotes as string | undefined;
  const why = reviewNotes
    ? `## Why you are correcting\nAn independent reviewer REJECTED the ${what}. Their notes, verbatim:\n\n${reviewNotes}`
    : `## Why you are correcting\nThe ${what} failed the deterministic validation.\n\n${gateFailureFeedback(ctx.state.data, report)}`;
  // ADR-0043: os critérios que falham, há quantas revisões e a evidência do revisor.
  const failing = reviewNotes ? failingSection(ctx.state) : "";
  // Emenda ADR-0024: o que rodadas anteriores tentaram e foi BLOCKED, para não repetir.
  const blocked = blockedSection(ctx.state);
  return [why, failing, blocked].filter(Boolean).join("\n\n");
}

/** Instrução do CORRECT: a tarefa original e o passo a passo da correção. */
export function correctionInstruction(original: string, scope = ""): string {
  return [
    taskBlock(original),
    "",
    "Correction steps:",
    "1. Read <handoff> in <run_context>: why you are correcting, the current diff and the run notes. Done when you can name the failing gate or each reviewer point.",
    `2. Fix each point at its root cause, editing on top of the work already in the diff${scope}. Done when every point has a change or a file:line showing it already holds.`,
    "3. Run the failing gate's command yourself when run_command allows it. Done when it passes, or when you can state why it cannot run here.",
    "4. Finish with your report (see role in <run_context>); the gates then run again.",
  ].join("\n");
}

/**
 * SPEC-0013 Q57.1 (A61): IMPLEMENT (e CORRECT, D4) que para no limite de iterações/exploração
 * com mudanças desde o início da fase não descarta o trabalho — os portões decidem (verde → REVIEW, vermelho →
 * CORRECT). Sem mudança nova, ou com o diff indisponível, segue `halted_no_progress`.
 */
const SALVAGEABLE = new Set(["max_iterations", "exploration_limit"]);

/**
 * Auditoria de desfechos D4 (run `085c7a`): o HEAD no início da fase. O resgate compara contra
 * ele, não contra o HEAD do fim — o agente que commita (ou faz merge) dentro da fase deixava o
 * diff vazio e o trabalho perdido. `undefined` sem git ou sem commit (diff contra o HEAD).
 */
async function phaseBase(ctx: Ctx): Promise<string | undefined> {
  try {
    const r = await ctx.sh("git rev-parse --verify -q 'HEAD^{commit}'");
    const sha = r.stdout.trim().toLowerCase();
    return r.exitCode === 0 && /^[0-9a-f]{40,64}$/.test(sha) ? sha : undefined;
  } catch {
    return undefined;
  }
}

async function diffText(ctx: Ctx, base?: string): Promise<string | null> {
  const d = await repoDiff(ctx.sh, base);
  return d.error ? null : d.diff;
}

/**
 * Q57.1 + D4: o agente parou no limite (`SALVAGEABLE`) e o diff desde a base da fase mudou —
 * commits feitos na fase contam. `before` null = diff indisponível no início: não resgata.
 */
async function salvageable(
  ctx: Ctx,
  result: AgentResult,
  base: string | undefined,
  before: string | null,
  /** O diff do fim, quando quem chama já o tem. */
  known?: string | null,
): Promise<boolean> {
  if (result.ok || !SALVAGEABLE.has(result.reason) || before === null) return false;
  const after = known !== undefined ? known : await diffText(ctx, base);
  return after !== null && after !== "" && after !== before;
}

/** Q57.3: aviso `stray_file_suspect` para cada arquivo novo com nome de rascunho (uma vez). */
async function warnStrayFiles(ctx: Ctx): Promise<void> {
  const files = await untrackedFiles(ctx.sh);
  const seen = new Set((ctx.state.data.strayWarned as string[] | undefined) ?? []);
  for (const path of files ?? []) {
    if (seen.has(path) || !isStrayFile(path)) continue;
    seen.add(path);
    ctx.log.emit("stray_file_suspect", { path });
  }
  ctx.state.data.strayWarned = [...seen];
}

const UNREVIEWED = new Set(["inconclusive", "no_verdict"]);
/**
 * ADR-0031: revisão sem veredito (inconclusiva ou sem APPROVED/REJECTED) não é aprovação nem
 * reprovação. O run para com este desfecho — gates verdes, mudança não revisada — sem CORRECT
 * (não há notas a corrigir) e sem fechar a wiki; `hx resume` volta ao REVIEW.
 */
export const HALTED_UNREVIEWED = "halted_unreviewed";

/** ADR-0032: resultado de um passe de revisão extra (o que a fase REVIEW lê dele). */
export interface ReviewPassResult {
  pass: string;
  status: "pass" | "block" | "failed";
  blocking: boolean;
  notes: string;
}

type Reviewer = (
  originalTask: string,
  extra?: string,
) => Promise<{
  approved: boolean;
  notes: string;
  status?: string;
  /** ADR-0043: ledger por critério validado; ausente com revisor legado. */
  criteria?: CriterionVerdict[];
  /** ADR-0043: painel de dois juízes (revisão sem independência de família). */
  panel?: { judges: string[]; verdicts: string[] };
}>;

/**
 * ADR-0043: da 2ª revisão com ledger em diante, o revisor recebe o ledger anterior e o diff
 * desde a revisão anterior (base: a árvore gravada naquela rodada). `undefined` na 1ª.
 */
async function deltaContext(ctx: Ctx, round: number): Promise<string | undefined> {
  const prev = ledgerOf(ctx.state).rounds.at(-1);
  if (!prev) return undefined;
  const delta = prev.ref
    ? formatDiff(await repoDiff(ctx.sh, prev.ref))
    : "(diff since the previous review unavailable: no git snapshot of that review; use the full diff below)";
  return reReviewBlock(round, lastLedgerLines(ctx.state), delta);
}

/**
 * SPEC-0016 L4: com `--spec`, o caminho aprovado segue para DOCUMENT → ARCHIVE em vez do DONE
 * (revisão inconclusiva não é aprovação: para em `halted_unreviewed`, ADR-0031). O fechamento da
 * wiki passa ao ARCHIVE.
 */
function documents(state: RunState): boolean {
  return closesSpec({ state }) !== null && !UNREVIEWED.has(String(state.data.reviewStatus));
}

/**
 * Fase REVIEW (compartilhada com o workflow `spec`). `guide` acrescenta orientação ao
 * revisor; a nota de impacto da wiki (ADR-0020) vai junto, sem chamada extra de LLM.
 * `deferCloseout`: o fechamento da wiki fica para uma fase depois desta (DOCUMENT/ARCHIVE).
 */
export function reviewPhase(
  guide?: (ctx: Ctx) => string | undefined,
  deferCloseout: (state: RunState) => boolean = () => false,
  passes?: (ctx: Ctx) => Promise<ReviewPassResult[]>,
): Phase {
  const closeout = (ctx: Ctx) => {
    if (!deferCloseout(ctx.state)) wikiCloseout(ctx);
  };
  return {
    async run(ctx) {
      const reviewer = ctx.state.data.reviewer as Reviewer | undefined;
      if (!reviewer) {
        ctx.state.data.reviewStatus = "skipped";
        closeout(ctx);
        return { ok: true, reason: "skipped" };
      }
      // ADR-0043: número da revisão, árvore revisada (base do próximo delta) e, da 2ª em
      // diante, o ledger anterior com o diff desde então.
      const round = nextReviewRound(ctx.state);
      const ref = await worktreeTree(ctx.sh);
      const delta = await deltaContext(ctx, round);
      const extra = [guide?.(ctx), wikiReviewNote(ctx), delta].filter(Boolean).join("\n\n");
      // ADR-0032: os passes selecionados pela regra do diff rodam em paralelo com o revisor.
      const [verdict, passResults] = await Promise.all([
        reviewer(task(ctx), extra === "" ? undefined : extra),
        passes ? passes(ctx) : Promise.resolve([]),
      ]);
      const reviewerStatus = verdict.status ?? (verdict.approved ? "approved" : "rejected");
      // ADR-0031: sem veredito não há aprovação, mesmo que o revisor diga `approved`; um passe
      // que bloqueia não substitui a revisão que não concluiu.
      if (UNREVIEWED.has(reviewerStatus)) {
        ctx.state.data.reviewStatus = reviewerStatus;
        return { ok: false, reason: HALTED_UNREVIEWED };
      }
      // ADR-0032: veredito em código — um passe com BLOCK e achado critical/high reprova; passe
      // que falhou não aprova nem reprova.
      const blocking = passResults.filter((p) => p.blocking);
      const approved = verdict.approved && blocking.length === 0;
      if (verdict.panel) {
        const panels = (ctx.state.data.reviewPanels as unknown[] | undefined) ?? [];
        ctx.state.data.reviewPanels = [...panels, { round, ...verdict.panel }];
      }
      // ADR-0043: o ledger da rodada (veredito do revisor; os passes reprovam à parte).
      if (verdict.criteria) {
        recordReview(ctx.state, {
          round,
          approved: verdict.approved,
          criteria: verdict.criteria,
          ref,
        });
        ctx.log.emit("review_ledger", ledgerSummary(ctx.state) ?? { round });
      }
      if (passResults.length)
        ctx.log.emit("review_verdict", {
          reviewer: reviewerStatus,
          approved,
          blockedBy: blocking.map((p) => p.pass),
          failedPasses: passResults.filter((p) => p.status === "failed").map((p) => p.pass),
        });
      ctx.state.data.reviewStatus = approved ? reviewerStatus : "rejected";
      if (!approved)
        ctx.state.data.reviewNotes = [
          verdict.approved ? "" : verdict.notes,
          ...blocking.map((p) => p.notes),
        ]
          .filter(Boolean)
          .join("\n\n");
      // Todo caminho aprovado leva a DONE (que o runner não executa): fecha a wiki aqui. Com
      // `--spec`, o caminho aprovado segue para DOCUMENT/ARCHIVE e o fechamento fica com o
      // ARCHIVE (SPEC-0016 L4).
      if (approved) closeout(ctx);
      return { ok: approved, reason: approved ? "approved" : "rejected" };
    },
    next(result) {
      if (result.reason === HALTED_UNREVIEWED) return "FAIL";
      return result.ok ? "DONE" : "CORRECT_CHECK";
    },
  };
}

/** Instrução do DOCUMENT (texto para o modelo, PROMPTING.md): as três seções da página da
 *  feature, em inglês como toda a wiki. */
export function documentInstruction(original: string, page: { path: string; content: string }) {
  return [
    taskBlock(original),
    "",
    "You are in the DOCUMENT phase: the change for the task above passed the validation gates and the review. The feature page below was generated from the task history and git; its `hx:gerado` blocks are maintained by code.",
    "",
    `<feature_page path="${page.path}">`,
    page.content.trimEnd(),
    "</feature_page>",
    "",
    "Steps:",
    "1. Read the feature page; open the spec and the changed files with read_file only where the page leaves a question. Done when you can say what the feature delivers to its user and what is still open.",
    "2. Write the three sections described below. Leave every file as it is: your sections are written into the page for you. Done when each section has content.",
    "",
    "Output: your final message is exactly these three sections, headings verbatim, written in English, with nothing before or after them:",
    "## Summary",
    "Two to five sentences: what the feature delivers and why, citing the spec ID.",
    "## Changelog entry",
    "One line `<Category>: <text>`, where Category is one of the Keep a Changelog categories: Added, Changed, Deprecated, Removed, Fixed, Security.",
    "## Open items",
    "One bullet per criterion left partial, item left out of scope or follow-up; the single line `None.` when there is none.",
  ].join("\n");
}

// ---------- SPEC-0013 Q36: fase PLAN por capacidade (opt-in) ----------

/** Arquivo do plano dentro do diretório do run: o único que o PLAN pode escrever. */
export const PLAN_FILE = "plan.md";
/** Teto do plano injetado no contexto do implementador. */
const PLAN_MAX_CHARS = 16_000;

/** Instrução do PLAN (texto para o modelo, PROMPTING.md). */
export function planInstruction(original: string, path: string): string {
  return [
    taskBlock(original),
    "",
    "You are in the PLAN phase: before any code changes, write the plan that the implementing agent will follow for the task above.",
    "",
    "Steps:",
    "1. Read the files the task names in Context and Scope; use grep and find_files for what is missing. Done when every criterion maps to a file:line that will change or that already satisfies it.",
    `2. Write the plan with write_file to \`${path}\`, the only file you may write in this phase. Done when the file has the three sections below.`,
    "3. Finish with your final message (see <run_context>).",
    "",
    "Plan file format (Markdown, in English, because an agent reads it):",
    "## Criteria map",
    "One line per criterion: `<#> → file:line → change | already met`.",
    "## Steps",
    "Numbered, in execution order; each step names the files it touches, the failing test it starts with, and how it is verified.",
    "## Risks and open questions",
    "Each assumption with the file:line that supports it; the single line `None.` when there is none.",
  ].join("\n");
}

function clipPlan(text: string): string {
  return text.length <= PLAN_MAX_CHARS
    ? text
    : `${text.slice(0, PLAN_MAX_CHARS)}\n… [truncated: ${text.length - PLAN_MAX_CHARS} more chars in the plan file]`;
}

/** O plano do PLAN para o contexto do implementador (IMPLEMENT e CORRECT); `undefined` sem plano. */
function planBlock(state: RunState): string | undefined {
  const plan = state.data.plan as { path: string; text: string } | undefined;
  if (!plan) return undefined;
  return [
    "The PLAN phase of this run wrote the plan below for <task>. Follow it; where the code you read contradicts it, the code wins: adapt, and name the deviation in your report.",
    `<plan path="${plan.path}">`,
    clipPlan(plan.text),
    "</plan>",
  ].join("\n");
}

/** Contexto do implementador: o do projeto e, com `--plan`, o plano (sem plano, o de sempre). */
function implementContext(ctx: Ctx): string {
  const base = ctx.state.data.context as string;
  const plan = planBlock(ctx.state);
  // ADR-0032: com REPRODUCE, os testes congelados e os comandos que viram portões.
  const repro = reproBlock(ctx);
  return plan || repro ? [base, plan, repro].filter(Boolean).join("\n\n") : base;
}

function readPlan(path: string): string | undefined {
  try {
    const text = existsSync(path) ? readFileSync(path, "utf8").trim() : "";
    return text === "" ? undefined : text;
  } catch {
    return undefined;
  }
}

/**
 * Fase PLAN: o perfil `planner`, no tier `[models] planner` (vazio/ausente = `model:` do
 * perfil), com escrita confinada a `<runDir>/plan.md`. Plano no arquivo, ou a resposta final
 * quando o arquivo ficou vazio; planner que para no limite com o arquivo escrito segue.
 */
const planPhase: Phase = {
  async run(ctx) {
    const abs = join(ctx.runDir, PLAN_FILE);
    const rel = relative(ctx.cfg.projectRoot, abs).split(sep).join("/");
    const result = await ctx.agent("planner", planInstruction(task(ctx), rel), {
      extraContext: ctx.state.data.context as string,
      model: ctx.cfg.models.planner || null,
      writePaths: [rel],
    });
    const fromFile = readPlan(abs);
    if (!result.ok && !(SALVAGEABLE.has(result.reason) && fromFile)) return agentOutcome(result);
    const text = fromFile ?? result.output.trim();
    if (text === "") return { ok: false, reason: "halted_no_progress" };
    if (!fromFile) writeFileSync(abs, `${text}\n`, "utf8");
    ctx.state.data.plan = { path: rel, text };
    // ADR-0032: com `[workflow] reproduce`, o REPRODUCE vem depois do PLAN.
    ctx.state.data.reproduceAfterPlan = ctx.cfg.workflow.reproduce;
    ctx.log.emit("plan_written", {
      path: rel,
      chars: text.length,
      source: fromFile ? "file" : "output",
    });
    return { ok: true, reason: "planned", artifacts: { plan: rel } };
  },
  next(result, state) {
    if (!result.ok) return "FAIL";
    return state.data.reproduceAfterPlan === true ? "REPRODUCE" : "IMPLEMENT";
  },
};

function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/**
 * Escala o CORRECT seguinte ao `models.strong` (uma vez por `max_model_escalations`). Escalar só
 * troca de modelo: sem `models.strong` diferente do atual a rodada seria a mesma (run
 * finance-plan 07b085 repetiu 5 rejeições até o operador parar) — devolve false e quem chama para.
 */
function escalate(ctx: Ctx, why: "stall" | "max_correction_loops"): boolean {
  if (ctx.state.escalations >= ctx.budget.maxModelEscalations) return false;
  const model = ctx.cfg.models.strong;
  const current = (ctx.state.data.model as string | null | undefined) ?? ctx.cfg.models.main;
  if (!model || model === current) {
    ctx.log.emit("escalation_skipped", { reason: "no_stronger_model", model: current ?? null });
    return false;
  }
  ctx.state.escalations += 1;
  ctx.log.emit("escalate_model", { model, why });
  ctx.state.data.model = model;
  return true;
}

/** Conta uma rodada de correção (o contador do report e o do teto de segurança). */
function countRound(ctx: Ctx, reason: "correct" | "escalated"): PhaseResult {
  ctx.state.correctionLoops += 1;
  ctx.state.data.correctionRounds = numberOr(ctx.state.data.correctionRounds, 0) + 1;
  ctx.log.emit("correction_loop", { n: ctx.state.correctionLoops });
  return { ok: true, reason };
}

export const implementWorkflow: Workflow = {
  name: "implement",
  describe: "Implementa uma tarefa, roda validações determinísticas e revisão independente.",
  input: schema,
  profiles: ["main"],
  closesSpec: true,
  initial: "IMPLEMENT",
  // SPEC-0013 Q36: só `plan: true` passa pelo PLAN; sem ele, as fases são as de sempre.
  // ADR-0032: `[workflow] reproduce` põe o REPRODUCE antes do IMPLEMENT (depois do PLAN).
  entry: (input, cfg) =>
    input.plan === true ? "PLAN" : cfg?.workflow.reproduce ? "REPRODUCE" : "IMPLEMENT",
  phases: {
    PLAN: planPhase,
    // ADR-0032: testes que falham agora, escritos só em `test_paths`, checados pelo orquestrador.
    REPRODUCE: {
      run: reproduce,
      next(result) {
        return result.ok ? "IMPLEMENT" : "FAIL";
      },
    },
    IMPLEMENT: {
      async run(ctx) {
        // ADR-0033 (rota T): a tabela de roteamento nomeia a skill quando a tarefa pede.
        const routed = routedSkillsText(task(ctx));
        const given = (ctx.state.data.instruction as string | undefined) ?? taskBlock(task(ctx));
        const instruction = routed ? `${given}\n\n${routed}` : given;
        // Q57.1: diff de antes, para não confundir sujeira prévia do working tree com progresso.
        // D4: os dois diffs contra o HEAD do início da fase, para o commit do agente contar.
        const base = await phaseBase(ctx);
        const before = await diffText(ctx, base);
        const { result, blocked } = await collectBlocked(ctx.log, () =>
          ctx.agent("main", instruction, {
            extraContext: implementContext(ctx),
            explorationLastCall: true,
          }),
        );
        recordRound(ctx.state, "IMPLEMENT", blocked, null);
        if (await salvageable(ctx, result, base, before)) {
          ctx.log.emit("implement_limit_salvaged", { reason: result.reason, phase: "IMPLEMENT" });
          return { ok: true, reason: "salvaged", output: result.output };
        }
        return agentOutcome(result);
      },
      next(result) {
        return result.ok ? "VALIDATE" : "FAIL";
      },
    },
    VALIDATE: {
      async run(ctx) {
        prepareWikiValidation(ctx);
        await warnStrayFiles(ctx);
        // ADR-0032: com REPRODUCE, os testes congelados e seus comandos entram como portões.
        const report = await withWikiGate(ctx, await gatesWithRepro(ctx));
        ctx.state.data.validation = report;
        ctx.state.data.simplifyNext = wantsSimplify(ctx, report.passed);
        // SPEC-0014 R1: nenhum portão rodou — o implement segue (não bloqueia), mas o evento
        // diz que "passou" é vazio; o aviso `gates_empty` vai para o report pelo orquestrador.
        const summary = report.summary();
        ctx.log.emit("validation", {
          summary,
          passed: report.passed,
          ...(summary === "" ? { reason: "gates_empty" } : {}),
          ...validationFailureFields(report),
        });
        // O runner trata "DONE" como terminal e não executa a fase: o fechamento da wiki
        // roda na última fase antes dele (aqui, quando a revisão está desligada).
        if (report.passed && ctx.state.data.reviewEnabled === false && !documents(ctx.state))
          wikiCloseout(ctx);
        return { ok: report.passed, reason: report.passed ? "passed" : "failed" };
      },
      next(result, state) {
        if (result.ok && state.data.reviewEnabled === false)
          return documents(state) ? "DOCUMENT" : "DONE";
        if (result.ok) return state.data.simplifyNext === true ? "SIMPLIFY" : "REVIEW";
        return "CORRECT_CHECK";
      },
    },
    // ADR-0032: limpeza que preserva comportamento; vermelho restaura o snapshot, nunca CORRECT.
    SIMPLIFY: {
      run: simplify,
      next() {
        return "REVIEW";
      },
    },
    CORRECT_CHECK: {
      async run(ctx) {
        // Emenda ADR-0024: o último CORRECT esbarrou em bloqueio e não pôde progredir (regra em
        // `authorityStop`) — outra rodada, ou um modelo mais forte, repetiria o mesmo BLOCKED.
        const stuck = authorityStop(ctx.state);
        if (stuck) {
          ctx.state.data.needsAuthority = { targets: stuck.targets, reason: stuck.reason };
          ctx.log.emit("correction_needs_authority", { ...stuck });
          return { ok: false, reason: HALTED_NEEDS_AUTHORITY, output: stuck.reason };
        }
        // ADR-0043: teto de segurança de rodadas de correção no run (portão ou revisão).
        const rounds = numberOr(ctx.state.data.correctionRounds, 0);
        const cap = ctx.budget.maxReviewRounds;
        if (cap > 0 && rounds >= cap) {
          ctx.log.emit("correction_cap", { rounds, cap });
          return {
            ok: false,
            reason: "halted_max_corrections",
            output: `teto de segurança: ${rounds} rodadas de correção ([budget] max_review_rounds = ${cap})`,
          };
        }
        const fromLedger =
          ctx.state.history.at(-1)?.phase === "REVIEW" && rejectedByLedger(ctx.state);
        if (fromLedger) {
          // ADR-0043: reprovação com ledger — segue enquanto o conjunto que falha encolhe; na
          // primeira parada escala ao `models.strong` (uma vez), na seguinte para.
          ctx.state.data.fixedStreak = 0;
          const decision = progressDecision(ctx.state);
          if (decision.kind === "stall") {
            ctx.log.emit("review_stalled", { failing: decision.failing, reason: decision.reason });
            if (!escalate(ctx, "stall")) {
              ctx.state.data.noProgress = { failing: decision.failing, reason: decision.reason };
              return { ok: false, reason: HALTED_NO_PROGRESS, output: decision.reason };
            }
            return countRound(ctx, "escalated");
          }
        } else if (numberOr(ctx.state.data.fixedStreak, 0) >= ctx.budget.maxCorrectionLoops) {
          // Portão vermelho ou reprovação sem ledger (revisor legado): teto fixo de
          // `max_correction_loops` rodadas seguidas, depois um modelo mais forte, depois para.
          if (!escalate(ctx, "max_correction_loops"))
            return { ok: false, reason: "halted_max_corrections" };
          ctx.state.data.fixedStreak = 0;
          return countRound(ctx, "escalated");
        } else {
          ctx.state.data.fixedStreak = numberOr(ctx.state.data.fixedStreak, 0) + 1;
        }
        countRound(ctx, "correct");
        // ADR-0032: no laço `oracle_after_corrections`, o oracle aconselha o próximo CORRECT;
        // `blocker` com confiança alta encerra o run aqui.
        const stop = await consultOracle(ctx, () =>
          correctionHandoff(ctx.sh, {
            feedback: correctionFeedback(ctx, "change"),
            notes: readNotes(ctx.runDir),
          }),
        );
        if (stop) return stop;
        return { ok: true, reason: "correct" };
      },
      next(result) {
        if (!result.ok) return "FAIL";
        return "CORRECT";
      },
    },
    CORRECT: {
      async run(ctx) {
        const advisor = takeAdvisorBlock(ctx);
        const feedback = [correctionFeedback(ctx, "change"), advisor].filter(Boolean).join("\n\n");
        // SPEC-0013 Q22: o CORRECT parte do estado atual (diff + notas), sem reexplorar.
        const handoff = await correctionHandoff(ctx.sh, {
          feedback,
          notes: readNotes(ctx.runDir),
        });
        ctx.state.data.reviewNotes = undefined;
        // Emenda ADR-0024: bloqueios da rodada e se o diff mudou (`null` = diff indisponível) —
        // o CORRECT_CHECK seguinte decide com isso se ainda há progresso possível. D4: diffs
        // contra o HEAD do início da fase (um commit do agente é mudança, não diff vazio).
        const base = await phaseBase(ctx);
        const before = await diffText(ctx, base);
        const { result, blocked } = await collectBlocked(ctx.log, () =>
          ctx.agent("main", correctionInstruction(task(ctx)), {
            extraContext: implementContext(ctx),
            model: (ctx.state.data.model as string | null | undefined) ?? null,
            handoff,
            explorationLastCall: true,
          }),
        );
        const after = before === null ? null : await diffText(ctx, base);
        recordRound(ctx.state, "CORRECT", blocked, after === null ? null : after !== before);
        // Q57.1 + D4: CORRECT que para no limite com mudança desde a base da fase vai aos
        // portões em vez de descartar a rodada.
        if (await salvageable(ctx, result, base, before, after)) {
          ctx.log.emit("implement_limit_salvaged", { reason: result.reason, phase: "CORRECT" });
          return { ok: true, reason: "salvaged", output: result.output };
        }
        return agentOutcome(result);
      },
      next(result) {
        return result.ok ? "VALIDATE" : "FAIL";
      },
    },
    REVIEW: {
      ...reviewPhase(undefined, documents, runReviewPasses),
      next(result, state) {
        if (result.reason === HALTED_UNREVIEWED) return "FAIL";
        if (!result.ok) return "CORRECT_CHECK";
        return documents(state) ? "DOCUMENT" : "DONE";
      },
    },
    // SPEC-0016 L4: página da feature com as três seções do agente.
    DOCUMENT: {
      async run(ctx) {
        const draft = featureDraft(ctx);
        const result = await ctx.agent("main", documentInstruction(task(ctx), draft), {
          extraContext: ctx.state.data.context as string,
        });
        if (!result.ok && result.reason === "interrupted") return agentOutcome(result);
        // O trabalho já foi aprovado: sem as seções, a página fica com os marcadores a preencher.
        if (!result.ok) ctx.log.emit("feature_document_degraded", { reason: result.reason });
        featureDocument(ctx, result.ok ? parseAgentSections(result.output) : {});
        return { ok: true, reason: "documented" };
      },
      next(result) {
        return result.ok ? "ARCHIVE" : "FAIL";
      },
    },
    // SPEC-0016 L4: spec `implemented (feature: …)`, CHANGELOG e log da wiki.
    ARCHIVE: {
      async run(ctx) {
        featureArchive(ctx);
        return { ok: true, reason: "archived" };
      },
      next() {
        return "DONE";
      },
    },
    DONE: {
      async run() {
        return { ok: true, reason: "completed" };
      },
      next() {
        return "DONE";
      },
    },
  },
};
