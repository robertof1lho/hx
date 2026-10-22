// Revisão independente (perfil `reviewer`): a fase REVIEW do workflow (`reviewChange`, diff do
// working tree) e a revisão avulsa do `hx review` (`reviewDiff`, diff já calculado). O veredito
// sai do texto (`parseVerdict`); revisão que não concluiu não vira reprovação NEM aprovação.
// decisão: ADR-0031 (revisão inconclusiva não aprova; turno final de veredito sempre ligado)
// decisão: ADR-0043 (ledger por critério com evidência; painel de dois juízes quando degradada)
import { DESIGN_PATH, designContext, uiReviewChecklist } from "../design/contract.ts";
import type { AgentResult } from "../kernel/loop.ts";
import { familyOf } from "../kernel/model-family.ts";
import type { Runner } from "../kernel/runners.ts";
import { buildOperations } from "../operations/factory.ts";
import {
  type CriterionVerdict,
  failingCriteria,
  ledgerRepairRequest,
  mergeLedgers,
  newFilesBlock,
  parseLedger,
  parseVerdict,
  reviewRequest,
  unevidenced,
} from "../prompts/review.ts";
import type { AgentProfile } from "../subagents/profiles.ts";
import { type RepoDiff, formatDiff, repoDiff, untrackedFiles } from "./handoff.ts";
import {
  type DesignRun,
  INCONCLUSIVE,
  type OrchestratorWiring,
  REVIEW_NOTES_MAX,
  type ReviewPanel,
  type ReviewVerdict,
  withRunContext,
} from "./types.ts";

/** O que a revisão usa do orquestrador (lido na hora da chamada: perfis e orçamento mudam). */
export type ReviewHost = Pick<
  OrchestratorWiring,
  | "cfg"
  | "log"
  | "profiles"
  | "position"
  | "withEagerSkills"
  | "toolsOf"
  | "runnerFor"
  | "budgetFor"
  | "runContextFor"
  | "contextBlock"
  | "llm"
>;

/** Uma rodada de um juiz: o resultado do agente e o modelo degradado que o serviu, se houve. */
interface JudgeRun {
  res: AgentResult;
  /** ADR-0030 `prefer`: modelo da família do implementador que serviu o juiz; null = independente. */
  degraded: string | null;
}

/** Veredito de um juiz já validado pelo ledger (ADR-0043). */
interface Judged {
  model: string;
  approved: boolean;
  notes: string;
  criteria?: CriterionVerdict[];
}

/**
 * Roda o perfil de revisor (já com modelo) sobre `message`, observando se o LLMClient o serviu
 * com a família do implementador (`model_family_degraded` deste agente durante a rodada).
 */
async function runJudge(
  host: ReviewHost,
  base: AgentProfile,
  model: string | null,
  maxIterations: number,
  message: string,
): Promise<JudgeRun> {
  const profile = host.withEagerSkills({ ...base, model, maxIterations, finalVerdict: true });
  const budget = host.budgetFor({ fraction: 0.5 });
  const child: Runner = host.runnerFor(profile, 1, { budget });
  const subset = host.toolsOf(profile);
  const runContext = host.runContextFor({
    workflow: host.position().workflow,
    phase: "REVIEW",
    profile,
    tools: subset,
    budget,
  });
  let degraded: string | null = null;
  const stop = host.log.subscribe((rec) => {
    if (rec.kind === "model_family_degraded" && rec.agent === profile.name)
      degraded = String(rec.model ?? "") || degraded;
  });
  try {
    // AGENTS.md e CONTEXT.md (os padrões que o revisor promete aplicar) na parte estável, antes
    // do `<run_context>`; o diff vem depois, na mensagem — o prefixo fica em cache.
    const extraContext = withRunContext(reviewerContext(host, profile), runContext);
    const res = await child.run(profile, subset, message, { extraContext });
    return { res, degraded };
  } finally {
    stop();
  }
}

/** Contexto do projeto para o revisor: o mesmo dos agentes de fase, catálogo filtrado para ele. */
function reviewerContext(host: ReviewHost, profile: AgentProfile) {
  return host.contextBlock(undefined, undefined, undefined, profile);
}

/**
 * ADR-0043: valida o ledger de um juiz. Reprovação sem `arquivo:linha` (ou veredito que não
 * bate com o ledger) pede UMA correção ao mesmo juiz; o que seguir sem evidência vira `met`
 * (`review_invalid_rejection`) — o laço nunca roda sobre reprovação sem evidência. Sem ledger
 * (revisor legado) vale a 1ª linha, como antes.
 */
async function settle(
  host: ReviewHost,
  model: string,
  output: string,
  repair: (message: string) => Promise<AgentResult>,
): Promise<Judged> {
  let notes = output;
  let verdict = parseVerdict(notes) === true;
  let ledger = parseLedger(notes);
  if (ledger === null) return { model, approved: verdict, notes };
  const bad = () => unevidenced(ledger ?? []).map((c) => c.id);
  const mismatch = () => verdict !== (failingCriteria(ledger ?? []).length === 0);
  if (bad().length || mismatch()) {
    host.log.emit("review_ledger_repair", { model, criteria: bad(), mismatch: mismatch() });
    const fixed = await repair(ledgerRepairRequest(notes, bad()));
    const again = fixed.ok ? parseLedger(fixed.output) : null;
    if (again !== null && parseVerdict(fixed.output) !== null) {
      notes = fixed.output;
      verdict = parseVerdict(notes) === true;
      ledger = again;
    }
  }
  const invalid = bad();
  if (invalid.length || (!verdict && failingCriteria(ledger).length === 0)) {
    host.log.emit("review_invalid_rejection", {
      model,
      criteria: invalid,
      reason: invalid.length ? "unevidenced" : "rejected_without_failing_criterion",
    });
  }
  const criteria = ledger.map((c) =>
    invalid.includes(c.id)
      ? {
          ...c,
          verdict: "met" as const,
          evidence: `(rejeição sem evidência descartada) ${c.evidence}`.trim(),
        }
      : c,
  );
  // O ledger decide: aprovado exatamente quando nenhum critério falha com evidência.
  return { model, approved: failingCriteria(criteria).length === 0, notes, criteria };
}

/** O juiz degradado e o de outra família julgam o mesmo pedido; aprova só se os dois aprovam. */
function panelVerdict(a: Judged, b: Judged): { judged: Judged; panel: ReviewPanel } {
  const criteria =
    a.criteria && b.criteria
      ? mergeLedgers([
          { judge: a.model, criteria: a.criteria },
          { judge: b.model, criteria: b.criteria },
        ])
      : (a.criteria ?? b.criteria);
  const approved = a.approved && b.approved;
  const notes = [a, b]
    .filter((j) => approved || !j.approved)
    .map((j) => `### Juiz ${j.model}\n${j.notes.trim()}`)
    .join("\n\n");
  return {
    judged: {
      model: `${a.model}+${b.model}`,
      approved,
      notes,
      ...(criteria ? { criteria } : {}),
    },
    panel: {
      judges: [a.model, b.model],
      verdicts: [a, b].map((j) => (j.approved ? "approved" : "rejected")),
    },
  };
}

/**
 * Fase REVIEW do workflow: o perfil `reviewer` sobre o diff do working tree (com arquivos novos
 * listados à parte e, em tarefa de UI, contrato de design e checklist). ADR-0031: todo fim por
 * limite passa pelo turno final de veredito (`finalVerdict` forçado aqui, qualquer que seja o
 * perfil); revisão inconclusiva ou sem veredito devolve `approved: false` com status
 * `inconclusive`/`no_verdict` — quem chama para o run (`halted_unreviewed`), não corrige.
 */
export async function reviewChange(
  host: ReviewHost,
  task: string,
  design?: DesignRun,
  extra?: string,
  /** Commit do início do run: o diff parte dele, para os commits feitos no run entrarem (D4). */
  runBase?: string,
): Promise<ReviewVerdict> {
  const base = host.profiles().reviewer;
  if (!base)
    return { approved: true, notes: "(sem perfil de revisor configurado)", status: "skipped" };
  // `||` e não `??`: config.toml traz `reviewer = ""` de propósito (usar o
  // `model:` do próprio perfil, ADR-0013). `??` não cai em string vazia.
  const model = host.cfg.models.reviewer || base.model;
  const ui = design?.applied && design.contract ? design.contract : null;
  // SPEC-0012 §11: revisão de UI (contrato + checklist + diff) tem piso próprio de
  // iterações; o review comum segue com o `max_iterations` do perfil.
  const maxIterations = ui
    ? Math.max(base.maxIterations, host.cfg.uiReviewMaxIterations)
    : base.maxIterations;
  const report = ui ? design?.report : undefined;
  // SPEC-0012 §6 / F42: reviewer de UI recebe contrato + checklist; sem poder ler
  // o contrato, falha antes do modelo em vez de omiti-lo em silêncio.
  const profile = base;
  if (ui && profile.runtime === "model" && profile.tools.length) {
    if (!profile.tools.includes("read_file")) {
      throw new Error(
        `reviewer de UI '${profile.name}' não pode ler ${DESIGN_PATH} (sem read_file)`,
      );
    }
  }
  const uiBlock = ui ? `${designContext(ui)}\n\n${uiReviewChecklist()}` : undefined;
  // SPEC-0013 Q23: diff e --stat calculados via Operations e injetados (com teto);
  // sem isso o revisor gastava > 20 `run_command` procurando o diff.
  const ops = buildOperations(host.cfg.projectRoot, host.cfg.operations);
  // Auditoria Q23: arquivos novos entram no diff; git com falha vira aviso + evento.
  const repo = await repoDiff((cmd) => ops.run(cmd, host.cfg.operations.timeout), runBase);
  if (repo.error) host.log.emit("review_diff_unavailable", { error: repo.error });
  const diff = formatDiff(repo);
  // Q57.3: arquivos novos listados à parte, para o revisor recusar os que sobram.
  const fresh = await untrackedFiles((cmd) => ops.run(cmd, host.cfg.operations.timeout));
  const request = reviewRequest(task, [uiBlock, extra, diff, newFilesBlock(fresh ?? [])]);
  const judge = (m: string | null, message: string) =>
    runJudge(host, base, m, maxIterations, message);
  const first = await judge(model, request);
  const res = first.res;
  // SPEC-0013 Q02 / .ai/PROMPTING.md: APPROVED/REJECTED (e o legado APROVADO/REPROVADO).
  const verdict = parseVerdict(res.output);

  // Revisão que não terminou de forma limpa não reprovou nem aprovou — não concluiu (ADR-0031).
  if (!res.ok || INCONCLUSIVE.has(res.reason)) {
    host.log.emit("review_inconclusive", { reason: res.reason, notes: res.output.slice(0, 300) });
    if (report) {
      report.review = {
        checklist: true,
        approved: null,
        status: "inconclusive",
        reason: res.reason || "not_ok",
      };
    }
    return {
      approved: false,
      notes: `(revisão inconclusiva: ${res.reason || "not_ok"}; sem veredito, a mudança não foi aprovada)`,
      status: "inconclusive",
    };
  }
  if (verdict === null) {
    host.log.emit("review_sem_veredito", { notes: res.output.slice(0, 300) });
    if (report) report.review = { checklist: true, approved: null, status: "no_verdict" };
    return {
      approved: false,
      notes: `(revisor não emitiu APPROVED/REJECTED na 1ª linha; a mudança não foi aprovada)

${res.output}`.trim(),
      status: "no_verdict",
    };
  }
  const firstModel = first.degraded ?? model ?? "reviewer";
  let judged = await settle(host, firstModel, res.output, async (m) => (await judge(model, m)).res);
  // ADR-0043: juiz servido pela família do implementador → segundo juiz de outra família.
  let panel: ReviewPanel | undefined;
  if (first.degraded) {
    const second = await panelJudge(
      host,
      first.degraded,
      (m, message) => judge(m, message),
      request,
    );
    if (second) {
      const merged = panelVerdict({ ...judged, model: first.degraded }, second);
      judged = merged.judged;
      panel = merged.panel;
      host.log.emit("review_panel", { ...panel, approved: judged.approved });
    }
  }
  const approved = judged.approved;
  if (report) {
    report.review = approved
      ? { checklist: true, approved: true, status: "approved" }
      : { checklist: true, approved: false, status: "rejected" };
  }
  // Notas inteiras (até 4000; a redação central do EventLog vale): o motivo de uma
  // reprovação costuma vir no fim, depois da tabela de critérios — com 400 ele sumia.
  host.log.emit("review", {
    approved,
    notes: judged.notes.slice(0, REVIEW_NOTES_MAX),
    ...(panel ? { judges: panel.judges } : {}),
  });
  return {
    approved,
    notes: judged.notes,
    status: approved ? "approved" : "rejected",
    ...(judged.criteria ? { criteria: judged.criteria } : {}),
    ...(panel ? { panel } : {}),
  };
}

/**
 * ADR-0043: o segundo juiz do painel — o primeiro de `[models] panel_reviewer` de família
 * conhecida e diferente da do juiz degradado, fora da memória de cota do LLMClient, que conclua
 * com veredito e sem degradar. `null` quando nenhum serve: fica a revisão degradada única (e o
 * aviso `model_family_degraded` de sempre), com `review_panel_unavailable`.
 */
async function panelJudge(
  host: ReviewHost,
  degradedModel: string,
  judge: (model: string, message: string) => Promise<JudgeRun>,
  request: string,
): Promise<Judged | null> {
  const chain = host.cfg.panelReviewer ?? [];
  if (chain.length === 0) return null;
  const families = host.cfg.modelFamilies;
  const own = familyOf(degradedModel, families);
  const skipped: { model: string; reason: string }[] = [];
  for (const candidate of chain) {
    const family = familyOf(candidate, families);
    if (family === null || family === own) {
      skipped.push({
        model: candidate,
        reason: family === null ? "unknown_family" : "same_family",
      });
      continue;
    }
    if (host.llm().unavailable?.(candidate) === true) {
      skipped.push({ model: candidate, reason: "unavailable" });
      continue;
    }
    const run = await judge(candidate, request);
    const verdict = parseVerdict(run.res.output);
    if (!run.res.ok || INCONCLUSIVE.has(run.res.reason) || verdict === null || run.degraded) {
      skipped.push({
        model: candidate,
        reason: run.degraded
          ? "degraded"
          : verdict === null && run.res.ok
            ? "no_verdict"
            : run.res.reason || "not_ok",
      });
      continue;
    }
    return settle(host, candidate, run.res.output, async (m) => (await judge(candidate, m)).res);
  }
  host.log.emit("review_panel_unavailable", { degraded: degradedModel, skipped });
  return null;
}

/**
 * SPEC-0015 G5: revisão avulsa (`hx review`) — o perfil `reviewer` sobre um diff já
 * calculado (de `--diff a..b` ou `gh pr diff`), não o do working tree. Mesmo modelo,
 * eager skills e prompt da fase REVIEW; mas, ao contrário do `review` do workflow, uma
 * revisão sem veredito devolve `approved: null` (quem chama decide; a CLI falha fechado).
 */
export async function reviewDiff(
  host: ReviewHost,
  task: string,
  diff: RepoDiff,
): Promise<{ approved: boolean | null; notes: string; status: string }> {
  const base = host.profiles().reviewer;
  if (!base)
    return { approved: null, notes: "(sem perfil de revisor configurado)", status: "skipped" };
  const model = host.cfg.models.reviewer || base.model;
  const profile = host.withEagerSkills({ ...base, model, finalVerdict: true });
  const budget = host.budgetFor({ fraction: 0.5 });
  const child: Runner = host.runnerFor(profile, 1, { budget });
  const subset = host.toolsOf(profile);
  const runContext = host.runContextFor({
    workflow: "review",
    phase: "REVIEW",
    profile,
    tools: subset,
    budget,
    position: {
      now: "independently review the diff injected in this message (a commit range or a pull request, not necessarily the working tree) against <task>",
      next: "your verdict is printed to the operator and may be posted on the pull request; no agent corrects the change in this run.",
      expects:
        "the first line is exactly APPROVED or REJECTED; below it, the justification in Brazilian Portuguese. On REJECTED, list each problem with file:line and what must change",
    },
  });
  const res = await child.run(profile, subset, reviewRequest(task, [formatDiff(diff)]), {
    extraContext: withRunContext(reviewerContext(host, profile), runContext),
  });
  const verdict = parseVerdict(res.output);
  if (!res.ok || INCONCLUSIVE.has(res.reason)) {
    host.log.emit("review_inconclusive", { reason: res.reason, notes: res.output.slice(0, 300) });
    return {
      approved: null,
      notes: `(revisão inconclusiva: ${res.reason || "not_ok"})\n\n${res.output}`.trim(),
      status: "inconclusive",
    };
  }
  if (verdict === null) {
    host.log.emit("review_sem_veredito", { notes: res.output.slice(0, 300) });
    return { approved: null, notes: res.output, status: "no_verdict" };
  }
  host.log.emit("review", { approved: verdict, notes: res.output.slice(0, REVIEW_NOTES_MAX) });
  return { approved: verdict, notes: res.output, status: verdict ? "approved" : "rejected" };
}
