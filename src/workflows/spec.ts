// Workflow `spec` (ADR-0020): o curador desenvolve uma SPEC na wiki, sem tocar em código.
//   DRAFT → VALIDATE → CORRECT_CHECK → CORRECT ↺ → REVIEW → DONE
// O orquestrador decide por código: se a spec existe, está completa, a wiki não regrediu e o
// curador ficou dentro de docs/. O LLM só redige (curador) e julga o mérito (revisor).
import type { AgentResult } from "../kernel/loop.ts";
import { type GateResult, ValidationReport } from "../validation/gates.ts";
import { loadDocs } from "../wiki/docs.ts";
import { loadTemplate, nextNumber } from "../wiki/scaffold.ts";
import { checkSpecComplete } from "../wiki/spec-check.ts";
import { workerDeclared } from "../workers/config.ts";
import { agentOutcome, implementWorkflow, reviewPhase } from "./implement.ts";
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
  | { kind: "worker"; specNumber: string; adrNumber: string; skeleton: string };

function workerMode(root: string): CuratorMode {
  const today = new Date().toISOString().slice(0, 10);
  const specNumber = nextNumber(root, "spec");
  return {
    kind: "worker",
    specNumber,
    adrNumber: nextNumber(root, "adr"),
    skeleton: loadTemplate(root, "SPEC")
      .replaceAll("{{NUMBER}}", specNumber)
      .replaceAll("{{DATE}}", today),
  };
}

function creationSteps(existing: string | undefined, mode: CuratorMode): string[] {
  if (existing) return ["2. Edite a spec existente."];
  if (mode.kind === "agent") {
    return ['2. Crie a página com `hx wiki new spec "<título>"` e edite o arquivo gerado.'];
  }
  return [
    `2. Crie \`docs/spec/SPEC-${mode.specNumber}-<slug-do-titulo>.md\` com write_file (número já reservado; slug em minúsculas, sem acento, com hífens).`,
    "   Parta deste esqueleto — troque `{{TITLE}}` pelo título e mantenha o cabeçalho:",
    "```markdown",
    mode.skeleton.trimEnd(),
    "```",
  ];
}

function adrStep(mode: CuratorMode): string {
  return mode.kind === "agent"
    ? '4. Decisão cara de reverter vira ADR (`hx wiki new adr "<título>"`) e a spec a cita.'
    : `4. Decisão cara de reverter vira ADR em \`docs/adr/ADR-${mode.adrNumber}-<slug>.md\` (número reservado; copie o formato de uma ADR existente) e a spec a cita.`;
}

function draftInstruction(
  request: string,
  existing: string | undefined,
  mode: CuratorMode,
): string {
  const head = existing
    ? `Revise a ${existing} conforme o pedido abaixo, sem criar outra spec.`
    : "Desenvolva uma SPEC para o pedido abaixo.";
  const closing =
    mode.kind === "agent"
      ? "5. O status continua `proposta`. Escreva só em docs/; não altere código."
      : "5. O status continua `proposta`. Você só consegue escrever em docs/ e não tem a CLI `hx`: o índice, o log e o lint são do harness; não os edite. Fonte bruta entra por `wiki_ingest`, não por write_file.";
  return [
    `${head} Siga a skill \`wiki\` (fluxo de spec).`,
    "1. Investigue o código com as ferramentas de leitura e cite evidência (arquivo:linha) no Problema.",
    ...creationSteps(existing, mode),
    "3. Preencha TODAS as seções: Problema, Decisões (IDs D1…, com o porquê), Critérios de aceite",
    "   (tabela `| # | Critério | Como se verifica |`, cada critério verificável), Fora de escopo e Riscos.",
    adrStep(mode),
    closing,
    "",
    `Pedido:\n${request}`,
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
  opts: { model?: string | null } = {},
): Promise<AgentResult> {
  const root = ctx.cfg.projectRoot;
  if (await workerDeclared(root, CURATOR_WORKER)) {
    return ctx.worker(CURATOR_WORKER, instruction(workerMode(root)));
  }
  ctx.log.emit("wiki_curator_fallback", {
    reason: `worker '${CURATOR_WORKER}' ausente ou desabilitado na política de workers`,
  });
  return ctx.agent("curator", instruction({ kind: "agent" }), {
    extraContext: ctx.state.data.context as string,
    ...(opts.model !== undefined ? { model: opts.model } : {}),
  });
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
        "git indisponível nesta run: não dá para verificar que só docs/ mudou. Rode o workflow spec num repositório git acessível (no ai-jail, o .git de um worktree precisa estar montado).",
      skipped: false,
    };
  }
  const before = new Set(start);
  const outside = now.filter((p) => !before.has(p) && !p.startsWith("docs/"));
  return {
    name: "escopo-docs",
    passed: outside.length === 0,
    exitCode: outside.length === 0 ? 0 : 1,
    output: `O curador alterou arquivos fora de docs/: ${outside.join(", ")}. Reverta-os; esta run só escreve documentação.`,
    skipped: false,
  };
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
        const result = await runCurator(ctx, () => instruction, {
          model: (ctx.state.data.model as string | null | undefined) ?? null,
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
