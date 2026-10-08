// Revisão independente (perfil `reviewer`): a fase REVIEW do workflow (`reviewChange`, diff do
// working tree) e a revisão avulsa do `hx review` (`reviewDiff`, diff já calculado). O veredito
// sai do texto (`parseVerdict`); revisão que não concluiu não vira reprovação NEM aprovação.
// decisão: ADR-0030 (revisão inconclusiva não aprova; turno final de veredito sempre ligado)
import { DESIGN_PATH, designContext, uiReviewChecklist } from "../design/contract.ts";
import type { Runner } from "../kernel/runners.ts";
import { buildOperations } from "../operations/factory.ts";
import { newFilesBlock, parseVerdict, reviewRequest } from "../prompts/review.ts";
import { type RepoDiff, formatDiff, repoDiff, untrackedFiles } from "./handoff.ts";
import {
  type DesignRun,
  INCONCLUSIVE,
  type OrchestratorWiring,
  REVIEW_NOTES_MAX,
  type ReviewVerdict,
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
>;

/**
 * Fase REVIEW do workflow: o perfil `reviewer` sobre o diff do working tree (com arquivos novos
 * listados à parte e, em tarefa de UI, contrato de design e checklist). ADR-0030: todo fim por
 * limite passa pelo turno final de veredito (`finalVerdict` forçado aqui, qualquer que seja o
 * perfil); revisão inconclusiva ou sem veredito devolve `approved: false` com status
 * `inconclusive`/`no_verdict` — quem chama para o run (`halted_unreviewed`), não corrige.
 */
export async function reviewChange(
  host: ReviewHost,
  task: string,
  design?: DesignRun,
  extra?: string,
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
  const profile = host.withEagerSkills({ ...base, model, maxIterations, finalVerdict: true });
  const report = ui ? design?.report : undefined;
  const budget = host.budgetFor({ fraction: 0.5 });
  const child: Runner = host.runnerFor(profile, 1, { budget });
  const subset = host.toolsOf(profile);
  // SPEC-0012 §6 / F42: reviewer de UI recebe contrato + checklist; sem poder ler
  // o contrato, falha antes do modelo em vez de omiti-lo em silêncio.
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
  const repo = await repoDiff((cmd) => ops.run(cmd, host.cfg.operations.timeout));
  if (repo.error) host.log.emit("review_diff_unavailable", { error: repo.error });
  const diff = formatDiff(repo);
  // Q57.3: arquivos novos listados à parte, para o revisor recusar os que sobram.
  const fresh = await untrackedFiles((cmd) => ops.run(cmd, host.cfg.operations.timeout));
  const runContext = host.runContextFor({
    workflow: host.position().workflow,
    phase: "REVIEW",
    profile,
    tools: subset,
    budget,
  });
  const res = await child.run(
    profile,
    subset,
    reviewRequest(task, [uiBlock, extra, diff, newFilesBlock(fresh ?? [])]),
    {
      extraContext: runContext,
    },
  );
  // SPEC-0013 Q02 / .ai/PROMPTING.md: APPROVED/REJECTED (e o legado APROVADO/REPROVADO).
  const verdict = parseVerdict(res.output);

  // Revisão que não terminou de forma limpa não reprovou nem aprovou — não concluiu (ADR-0030).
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
  const approved = verdict;
  if (report) {
    report.review = approved
      ? { checklist: true, approved: true, status: "approved" }
      : { checklist: true, approved: false, status: "rejected" };
  }
  // Notas inteiras (até 4000; a redação central do EventLog vale): o motivo de uma
  // reprovação costuma vir no fim, depois da tabela de critérios — com 400 ele sumia.
  host.log.emit("review", { approved, notes: res.output.slice(0, REVIEW_NOTES_MAX) });
  return { approved, notes: res.output, status: approved ? "approved" : "rejected" };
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
    extraContext: runContext,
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
