// Workflow `spec` (ADR-0020): o curador desenvolve uma SPEC na wiki, sem tocar em código.
//   DRAFT → VALIDATE → CORRECT_CHECK → CORRECT ↺ → REVIEW → DONE
// O orquestrador decide por código: se a spec existe, está completa, a wiki não regrediu e o
// curador ficou dentro de docs/. O LLM só redige (curador) e julga o mérito (revisor).
import type { AgentResult } from "../kernel/loop.ts";
import { taskBlock } from "../prompts/run-context.ts";
import { type GateResult, ValidationReport, validationFailureFields } from "../validation/gates.ts";
import { loadDocs } from "../wiki/docs.ts";
import { deliverProposedAdr } from "../wiki/proposed-adr.ts";
import { loadTemplate, nextNumber } from "../wiki/scaffold.ts";
import { checkSpecComplete } from "../wiki/spec-check.ts";
import { workerDeclared } from "../workers/config.ts";
import {
  agentOutcome,
  correctionFeedback,
  correctionInstruction,
  implementWorkflow,
  reviewPhase,
} from "./implement.ts";
import type { Ctx, PhaseResult, Workflow } from "./types.ts";
import {
  changedFiles,
  prepareWikiValidation,
  wikiCloseout,
  wikiRunOf,
  withWikiGate,
} from "./wiki.ts";

const schema = {
  type: "object",
  required: ["task"],
  // `spec`: SPEC-NNNN existente a revisar em vez de criar uma nova.
  properties: { task: { type: "string" }, spec: { type: "string" } },
  additionalProperties: false,
};

function task(ctx: Ctx): string {
  const value = ctx.input.task;
  if (typeof value !== "string") throw new Error("input.task deve ser string");
  return value;
}

function specIds(root: string): string[] {
  return loadDocs(root)
    .filter((d) => d.kind === "spec" && d.id)
    .map((d) => d.id as string);
}

/** Nome do worker (`.ai/workers.toml`) que roda o curador sob jail (SPEC-0013 Q44). */
export const CURATOR_WORKER = "wiki-curator";

/**
 * Como o curador roda. `worker`: dentro do jail, só com as ferramentas de arquivo — o `hx`
 * não existe lá, então o harness reserva o número e entrega o esqueleto (`hx wiki new`),
 * e índice/log/lint ficam por conta dele. `agent`: em processo, com a CLI (recuo para
 * projetos cuja política de workers não declara `wiki-curator`).
 */
type CuratorMode =
  | { kind: "agent" }
  | {
      kind: "worker";
      specNumber: string;
      adrNumber: string;
      skeleton: string;
      adrSkeleton: string;
    };

/** Número de ADR reservado na primeira chamada do curador e fixo até o fim da run (ADR-0035). */
function reservedAdr(ctx: Ctx): string {
  const saved = ctx.state.data.adrReserved;
  if (typeof saved === "string") return saved;
  const number = nextNumber(ctx.cfg.projectRoot, "adr");
  ctx.state.data.adrReserved = number;
  return number;
}

function workerMode(root: string, adrNumber: string): CuratorMode {
  const today = new Date().toISOString().slice(0, 10);
  const specNumber = nextNumber(root, "spec");
  const fill = (text: string, number: string) =>
    text.replaceAll("{{NUMBER}}", number).replaceAll("{{DATE}}", today);
  return {
    kind: "worker",
    specNumber,
    adrNumber,
    skeleton: fill(loadTemplate(root, "SPEC"), specNumber),
    adrSkeleton: fill(loadTemplate(root, "ADR"), adrNumber),
  };
}

function creationStep(existing: string | undefined, mode: CuratorMode): string[] {
  if (existing) return [`2. Edit ${existing} in place. Done when the file holds your revision.`];
  if (mode.kind === "agent") {
    return [
      '2. Create the page with `hx wiki new spec "<title>"` (via run_command) and edit the generated file. Done when the file exists under docs/spec/.',
    ];
  }
  return [
    `2. Create \`docs/spec/SPEC-${mode.specNumber}-<title-slug>.md\` with write_file (the number is reserved for you; slug lowercase, no accents, hyphens). Start from this skeleton: replace \`{{TITLE}}\` with the title and keep the header. Done when the file exists.`,
    "```markdown",
    mode.skeleton.trimEnd(),
    "```",
  ];
}

// decisão: ADR-0035 — o worker não grava docs/adr/ (protegido): devolve o texto e o harness grava.
function adrStep(mode: CuratorMode): string[] {
  if (mode.kind === "agent") {
    return [
      '4. A decision that is expensive to reverse becomes an ADR (`hx wiki new adr "<title>"`) and the SPEC cites it. Done when every such decision has an ADR, or there is none.',
    ];
  }
  return [
    `4. A decision that is expensive to reverse becomes ADR-${mode.adrNumber} (number reserved; one ADR per task). docs/adr/ is protected, so do not write it: put the full ADR text in your final message under \`ADR proposta\`, as one fenced markdown block starting with \`# ADR-${mode.adrNumber}: <title>\` and filled from this skeleton, with Status \`proposed\`. The harness writes it to docs/adr/ when you finish, so the SPEC cites ADR-${mode.adrNumber}. Done when the decision is in that block and the SPEC cites it, or there is no such decision.`,
    "```markdown",
    mode.adrSkeleton.trimEnd(),
    "```",
  ];
}

function draftInstruction(
  request: string,
  existing: string | undefined,
  mode: CuratorMode,
): string {
  const goal = existing
    ? `Revise ${existing} as the request in <task> asks, without creating another SPEC.`
    : "Write one new SPEC for the request in <task>.";
  const limits =
    mode.kind === "agent"
      ? "5. Keep the status `proposed` and write only under docs/; code stays untouched. Done when `git status` shows changes only under docs/."
      : "5. Keep the status `proposed`. You can write only under docs/ and you have no wiki CLI: docs/index.md and docs/log.md are regenerated and the wiki lint runs after you, so leave those files alone. Add raw sources with `wiki_ingest`, not write_file. Done when your changes are only the SPEC (and any ADR) files.";
  return [
    taskBlock(request),
    "",
    `${goal} Follow the \`wiki\` skill (SPEC flow); open it with skill_open if it is not already in your context.`,
    "1. Investigate the code with the read tools and collect evidence (file:line) for the Problem section. Done when each claim in the Problem has a file:line.",
    ...creationStep(existing, mode),
    "3. Fill EVERY section: Problem, Domain (bounded context and glossary terms; follow the `modelo-de-dominio` skill in your context), Decisions (IDs D1…, each with its why), Acceptance criteria (table `| # | Criterion | How to verify |`, each criterion verifiable), Out of scope and Risks, in English. Done when no template text is left and every criterion has a `How to verify` cell.",
    ...adrStep(mode),
    limits,
  ].join("\n");
}

/**
 * Roda o curador. Com `wiki-curator` declarado e habilitado na política de workers, é um
 * worker sob jail (escrita só em `docs/**`, ADR-0016); sem ele, recua ao agente `curator`
 * em processo e registra `wiki_curator_fallback` — o `escopo-docs` cobre os dois casos.
 */
async function runCurator(
  ctx: Ctx,
  instruction: (mode: CuratorMode) => string,
  opts: { model?: string | null; handoff?: string } = {},
): Promise<AgentResult> {
  const root = ctx.cfg.projectRoot;
  if (await workerDeclared(root, CURATOR_WORKER)) {
    const result = await ctx.worker(
      CURATOR_WORKER,
      instruction(workerMode(root, reservedAdr(ctx))),
      opts.handoff ? { handoff: opts.handoff } : {},
    );
    if (result.reason === "completed") deliverAdr(ctx, result.output);
    return result;
  }
  ctx.log.emit("wiki_curator_fallback", {
    reason: `worker '${CURATOR_WORKER}' ausente ou desabilitado na política de workers`,
  });
  return ctx.agent("curator", instruction({ kind: "agent" }), {
    extraContext: ctx.state.data.context as string,
    ...(opts.model !== undefined ? { model: opts.model } : {}),
    ...(opts.handoff ? { handoff: opts.handoff } : {}),
  });
}

/**
 * ADR-0035: grava o ADR que o worker devolveu sob `ADR proposta`, no número reservado. Uma
 * recusa (número já ocupado) fica no estado e reprova o portão `adr-proposta` no VALIDATE.
 */
function deliverAdr(ctx: Ctx, output: string): void {
  const number = reservedAdr(ctx);
  const owned = ctx.state.data.adrWritten as string | undefined;
  const delivery = deliverProposedAdr(ctx.cfg.projectRoot, number, output, owned);
  if (delivery.kind === "absent") return;
  ctx.log.emit("adr_proposta", {
    number,
    outcome: delivery.kind,
    ...(delivery.kind === "written" ? { path: delivery.path } : { reason: delivery.reason }),
  });
  if (delivery.kind === "written") {
    ctx.state.data.adrWritten = delivery.path;
    ctx.state.data.adrRefused = undefined;
  } else {
    ctx.state.data.adrRefused = delivery.reason;
  }
}

function adrGate(ctx: Ctx): GateResult[] {
  const reason = ctx.state.data.adrRefused;
  if (typeof reason !== "string") return [];
  return [
    {
      name: "adr-proposta",
      passed: false,
      exitCode: 1,
      output: `Your proposed ADR was not written: ${reason}. Existing ADRs are immutable; drop the citation from the SPEC or propose the ADR again at the reserved number.`,
      skipped: false,
    },
  ];
}

/** Portão `escopo-docs`: só docs/ mudou desde o início da run. SPEC-0013 Q40: sem git
 *  (`null` no início ou agora) o escopo não é verificável e o portão reprova. */
export function scopeGate(start: string[] | null, now: string[] | null): GateResult {
  if (start === null || now === null) {
    return {
      name: "escopo-docs",
      passed: false,
      exitCode: 1,
      output:
        "git is unavailable in this run, so the gate cannot verify that only docs/ changed. Run the spec workflow in a reachable git repository (inside ai-jail, a worktree's .git must be mounted).",
      skipped: false,
    };
  }
  const before = new Set(start);
  const outside = now.filter((p) => !before.has(p) && !p.startsWith("docs/"));
  return {
    name: "escopo-docs",
    passed: outside.length === 0,
    exitCode: outside.length === 0 ? 0 : 1,
    output: `Files outside docs/ changed: ${outside.join(", ")}. Revert them; this run writes documentation only.`,
    skipped: false,
  };
}

const REVIEW_GUIDE = (id: string): string =>
  `This change is a SPEC (${id}), not code. Judge it on four questions: is the problem real and backed by file:line evidence? Does each decision state its why? Is each criterion verifiable through its 'How to verify' cell? Is what stays out of scope stated? REJECT naming the section that fails a question, or APPROVE.`;

export const specWorkflow: Workflow = {
  name: "spec",
  describe:
    "Desenvolve uma SPEC na wiki (docs/spec): investiga, redige, valida completude e revisa. Não altera código.",
  input: schema,
  profiles: ["curator"],
  initial: "DRAFT",
  phases: {
    ...implementWorkflow.phases,
    DRAFT: {
      async run(ctx): Promise<PhaseResult> {
        if (!wikiRunOf(ctx)) return { ok: false, reason: "wiki_inativa" };
        const root = ctx.cfg.projectRoot;
        const existing = typeof ctx.input.spec === "string" ? ctx.input.spec : undefined;
        ctx.state.data.specsBefore = specIds(root);
        ctx.state.data.startChanged = await changedFiles(ctx);
        const saved = ctx.state.data.instruction as string | undefined;
        const result = await runCurator(
          ctx,
          (mode) => saved ?? draftInstruction(task(ctx), existing, mode),
        );
        const outcome = agentOutcome(result); // SPEC-0013 Q01: só `completed` avança
        if (!outcome.ok) return outcome;
        const before = new Set(ctx.state.data.specsBefore as string[]);
        const created = specIds(root).filter((id) => !before.has(id));
        const target = existing ?? (created.length === 1 ? created[0] : undefined);
        if (!target) {
          return { ok: false, reason: created.length > 1 ? "varias_specs" : "sem_spec" };
        }
        ctx.state.data.specTarget = target;
        return { ok: true, reason: result.reason, output: result.output };
      },
      next(result) {
        return result.ok ? "VALIDATE" : "FAIL";
      },
    },
    VALIDATE: {
      async run(ctx): Promise<PhaseResult> {
        prepareWikiValidation(ctx);
        const target = ctx.state.data.specTarget as string;
        const start = ctx.state.data.startChanged as string[] | null | undefined;
        const scope = scopeGate(start === undefined ? [] : start, await changedFiles(ctx));
        const issues = checkSpecComplete(ctx.cfg.projectRoot, target);
        const wiki = await withWikiGate(ctx, new ValidationReport([]));
        const results: GateResult[] = [
          scope,
          {
            name: "spec-completa",
            passed: issues.length === 0,
            exitCode: issues.length === 0 ? 0 : 1,
            output: `${target} is incomplete:\n- ${issues.join("\n- ")}`,
            skipped: false,
          },
          ...adrGate(ctx),
          ...wiki.results,
        ];
        const report = new ValidationReport(results);
        ctx.state.data.validation = report;
        ctx.log.emit("validation", {
          summary: report.summary(),
          passed: report.passed,
          ...validationFailureFields(report),
        });
        if (report.passed && ctx.state.data.reviewEnabled === false) wikiCloseout(ctx);
        return { ok: report.passed, reason: report.passed ? "passed" : "failed" };
      },
      next(result, state) {
        if (result.ok) return state.data.reviewEnabled === false ? "DONE" : "REVIEW";
        return "CORRECT_CHECK";
      },
    },
    CORRECT: {
      async run(ctx): Promise<PhaseResult> {
        const handoff = correctionFeedback(ctx, "SPEC");
        ctx.state.data.reviewNotes = undefined;
        const target = ctx.state.data.specTarget as string | undefined;
        const adr = ctx.state.data.adrReserved as string | undefined;
        const adrNote = adr
          ? `; to change ADR-${adr}, put its full new text under \`ADR proposta\` again, since docs/adr/ is written only from that section`
          : "";
        const instruction = correctionInstruction(
          task(ctx),
          ` (the SPEC is ${target ?? "the one you drafted"}; stay under docs/${adrNote})`,
        );
        const result = await runCurator(ctx, () => instruction, {
          model: (ctx.state.data.model as string | null | undefined) ?? null,
          handoff,
        });
        return agentOutcome(result); // SPEC-0013 Q01: só `completed` avança
      },
      next(result) {
        return result.ok ? "VALIDATE" : "FAIL";
      },
    },
    // Mesma regra de revisão do `implement` (SPEC-0013 Q02), com a orientação de revisar uma spec.
    REVIEW: reviewPhase((ctx) => REVIEW_GUIDE(ctx.state.data.specTarget as string)),
  },
};
