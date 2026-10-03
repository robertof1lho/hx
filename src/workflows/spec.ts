// Workflow `spec` (ADR-0020): o curador desenvolve uma SPEC na wiki, sem tocar em código.
//   DRAFT → VALIDATE → CORRECT_CHECK → CORRECT ↺ → REVIEW → DONE
// O orquestrador decide por código: se a spec existe, está completa, a wiki não regrediu e o
// curador ficou dentro de docs/. O LLM só redige (curador) e julga o mérito (revisor).
import { type GateResult, ValidationReport } from "../validation/gates.ts";
import { loadDocs } from "../wiki/docs.ts";
import { checkSpecComplete } from "../wiki/spec-check.ts";
import { implementWorkflow } from "./implement.ts";
import type { Ctx, PhaseResult, Workflow } from "./types.ts";
import {
  changedFiles,
  prepareWikiValidation,
  wikiCloseout,
  wikiReviewNote,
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

function draftInstruction(request: string, existing: string | undefined): string {
  const head = existing
    ? `Revise a ${existing} conforme o pedido abaixo, sem criar outra spec.`
    : "Desenvolva uma SPEC para o pedido abaixo.";
  return [
    `${head} Siga a skill \`wiki\` (fluxo de spec).`,
    "1. Investigue o código com as ferramentas de leitura e cite evidência (arquivo:linha) no Problema.",
    existing
      ? "2. Edite a spec existente."
      : '2. Crie a página com `hx wiki new spec "<título>"` e edite o arquivo gerado.',
    "3. Preencha TODAS as seções: Problema, Decisões (IDs D1…, com o porquê), Critérios de aceite",
    "   (tabela `| # | Critério | Como se verifica |`, cada critério verificável), Fora de escopo e Riscos.",
    '4. Decisão cara de reverter vira ADR (`hx wiki new adr "<título>"`) e a spec a cita.',
    "5. O status continua `proposta`. Escreva só em docs/; não altere código.",
    "",
    `Pedido:\n${request}`,
  ].join("\n");
}

const REVIEW_GUIDE = (id: string): string =>
  `Esta mudança é uma SPEC (${id}), não código. Julgue: o problema é real e tem evidência? Cada decisão tem o porquê? Cada critério é verificável pela coluna 'Como se verifica'? O que fica de fora está dito? Reprove apontando a seção, ou aprove.`;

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
        const instruction =
          (ctx.state.data.instruction as string | undefined) ??
          draftInstruction(task(ctx), existing);
        const result = await ctx.agent("curator", instruction, {
          extraContext: ctx.state.data.context as string,
        });
        if (!result.ok && result.reason === "budget_exceeded") {
          return { ok: false, reason: result.reason, output: result.output };
        }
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
        const start = new Set((ctx.state.data.startChanged as string[] | undefined) ?? []);
        const outside = (await changedFiles(ctx)).filter(
          (p) => !start.has(p) && !p.startsWith("docs/"),
        );
        const issues = checkSpecComplete(ctx.cfg.projectRoot, target);
        const wiki = await withWikiGate(ctx, new ValidationReport([]));
        const results: GateResult[] = [
          {
            name: "escopo-docs",
            passed: outside.length === 0,
            exitCode: outside.length === 0 ? 0 : 1,
            output: `O curador alterou arquivos fora de docs/: ${outside.join(", ")}. Reverta-os; esta run só escreve documentação.`,
            skipped: false,
          },
          {
            name: "spec-completa",
            passed: issues.length === 0,
            exitCode: issues.length === 0 ? 0 : 1,
            output: `A ${target} está incompleta:\n- ${issues.join("\n- ")}`,
            skipped: false,
          },
          ...wiki.results,
        ];
        const report = new ValidationReport(results);
        ctx.state.data.validation = report;
        ctx.log.emit("validation", { summary: report.summary(), passed: report.passed });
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
        const report = ctx.state.data.validation as { feedback(): string } | undefined;
        const reviewNotes = ctx.state.data.reviewNotes as string | undefined;
        const instruction = reviewNotes
          ? `Um revisor independente reprovou a spec:\n\n${reviewNotes}\n\nCorrija os pontos apontados.`
          : `A spec falhou na validação determinística.\n\n${report?.feedback() ?? ""}\n\nCorrija e reexecute.`;
        ctx.state.data.instruction = instruction;
        ctx.state.data.reviewNotes = undefined;
        const result = await ctx.agent("curator", instruction, {
          extraContext: ctx.state.data.context as string,
          model: (ctx.state.data.model as string | null | undefined) ?? null,
        });
        return {
          ok: result.ok || result.reason !== "budget_exceeded",
          reason: result.reason,
          output: result.output,
        };
      },
      next(result) {
        return result.ok ? "VALIDATE" : "FAIL";
      },
    },
    REVIEW: {
      async run(ctx): Promise<PhaseResult> {
        const reviewer = ctx.state.data.reviewer as
          | ((
              originalTask: string,
              extra?: string,
            ) => Promise<{ approved: boolean; notes: string }>)
          | undefined;
        if (!reviewer) {
          wikiCloseout(ctx);
          return { ok: true, reason: "skipped" };
        }
        const extra = [REVIEW_GUIDE(ctx.state.data.specTarget as string), wikiReviewNote(ctx)]
          .filter(Boolean)
          .join("\n\n");
        const verdict = await reviewer(task(ctx), extra);
        if (!verdict.approved) ctx.state.data.reviewNotes = verdict.notes;
        else wikiCloseout(ctx);
        return { ok: verdict.approved, reason: verdict.approved ? "approved" : "rejected" };
      },
      next(result) {
        return result.ok ? "DONE" : "CORRECT_CHECK";
      },
    },
  },
};
