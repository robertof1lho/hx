// Cola entre o orquestrador e a wiki (ADR-0020). As fases dos workflows chamam estas funções;
// toda a lógica está em src/wiki/. Sem wiki na run (`state.data.wiki` ausente), tudo é no-op.
import { relative } from "node:path";
import { type GateResult, ValidationReport } from "../validation/gates.ts";
import { loadDocs } from "../wiki/docs.ts";
import {
  type AgentSections,
  type RunRecord,
  appendChangelog,
  archivedStatus,
  defaultGit,
  parseChangelogEntry,
  runEvents,
  setSpecStatus,
  writeFeature,
} from "../wiki/feature.ts";
import { type WikiRun, checkWikiGate, refreshIndex } from "../wiki/gate.ts";
import { affectedPages, impactNote, parseGitStatus } from "../wiki/impact.ts";
import { INDEX_PATH } from "../wiki/index-gen.ts";
import { LOG_PATH, appendLog } from "../wiki/log.ts";
import type { Ctx } from "./types.ts";

/** Config que o ai-jail grava na raiz montada; nunca é trabalho do agente. */
const AI_JAIL_FILE = ".ai-jail";

const INFRA = new Set([INDEX_PATH, LOG_PATH, "docs/WIKI.md"]);

/** Arquivos que a árvore de trabalho mudou, sem os artefatos do próprio harness
 *  (`.ai/runs/` e o `.ai-jail` da raiz, que o ai-jail grava — Q31): eles não são alteração do agente e, num projeto que não os ignora no git,
 *  reprovariam o escopo de toda run.
 *
 *  SPEC-0013 Q40: `null` quando o git não responde (fora de repositório, ou worktree cujo
 *  `.git` aponta para fora do que o ai-jail montou). Falha fechada: quem chama decide —
 *  o escopo reprova, o impacto vira "desconhecido". Emite `wiki_git_unavailable` 1×/run. */
export async function changedFiles(
  ctx: Pick<Ctx, "sh" | "cfg" | "log" | "state">,
): Promise<string[] | null> {
  const status = await ctx.sh("git status --porcelain -uall");
  if (status.exitCode !== 0) {
    if (ctx.state.data.wikiGitUnavailable !== true) {
      ctx.state.data.wikiGitUnavailable = true;
      ctx.log.emit("wiki_git_unavailable", {
        exitCode: status.exitCode,
        stderr: status.stderr.trim().slice(0, 300),
      });
    }
    return null;
  }
  const runs = `${relative(ctx.cfg.projectRoot, ctx.cfg.runsDir).replace(/\\/g, "/")}/`;
  return parseGitStatus(status.stdout).filter((p) => !p.startsWith(runs) && p !== AI_JAIL_FILE);
}

export function wikiRunOf(ctx: Pick<Ctx, "state">): WikiRun | undefined {
  return ctx.state.data.wiki as WikiRun | undefined;
}

/** Antes dos portões: o índice é derivado, então o harness o regenera. Sem isso, o portão
 *  `wiki` do config.toml reprovaria por índice velho antes de o nosso rodar. */
export function prepareWikiValidation(ctx: Pick<Ctx, "state" | "cfg">): void {
  if (wikiRunOf(ctx)) refreshIndex(ctx.cfg.projectRoot);
}

/** Acrescenta o portão `wiki` ao relatório. Só roda com o código verde: a documentação
 *  descreve o código final, então cobrá-la antes disso gastaria um ciclo de correção. */
export async function withWikiGate(ctx: Ctx, report: ValidationReport): Promise<ValidationReport> {
  const wiki = wikiRunOf(ctx);
  if (!wiki || !report.passed) return report;
  const root = ctx.cfg.projectRoot;
  const outcome = checkWikiGate(root, wiki);
  ctx.log.emit("wiki_gate", {
    passed: outcome.passed,
    introduced: outcome.introduced.length,
    spec: wiki.spec,
  });

  // Impacto e trilha de edições: dependem do que o git diz que mudou na árvore de trabalho.
  const changed = await changedFiles(ctx);
  if (changed === null) {
    ctx.state.data.wikiImpactUnknown = true;
    ctx.state.data.wikiImpact = UNKNOWN_IMPACT;
    ctx.state.data.wikiTouched = [];
  } else {
    recordImpact(ctx, root, changed);
  }

  const gate: GateResult = {
    name: "wiki-regressao",
    passed: outcome.passed,
    exitCode: outcome.passed ? 0 : 1,
    output: outcome.output,
    skipped: false,
  };
  return new ValidationReport([...report.results, gate]);
}

const UNKNOWN_IMPACT =
  "Wiki impact unknown: git did not answer in this run, so there is no list of changed files. Check by hand whether any page under docs/ describes what changed.";

function recordImpact(ctx: Ctx, root: string, changed: string[]): void {
  ctx.state.data.wikiImpactUnknown = false;
  const affected = affectedPages(root, changed);
  ctx.state.data.wikiImpact = impactNote(affected);
  ctx.state.data.wikiTouched = changed.filter((p) => p.startsWith("docs/") && !INFRA.has(p));
  if (affected.length > 0) ctx.log.emit("wiki_impact", { pages: affected.map((a) => a.page) });
}

/** Nota para o revisor (zero chamadas extras de LLM): páginas que citam o que mudou. */
export function wikiReviewNote(ctx: Pick<Ctx, "state">): string | undefined {
  const note = ctx.state.data.wikiImpact;
  return typeof note === "string" && note !== "" ? note : undefined;
}

/** No DONE: trilha automática no log (spec fechada, páginas editadas) e índice final. */
export function wikiCloseout(ctx: Ctx): void {
  const wiki = wikiRunOf(ctx);
  if (!wiki) return;
  const root = ctx.cfg.projectRoot;
  const entries: string[] = [];
  if (wiki.spec) {
    const spec = loadDocs(root).find((d) => d.id === wiki.spec);
    appendLog(root, "spec", `${wiki.spec} ${spec?.statusKey ?? "?"} (run ${ctx.state.runId})`);
    entries.push(wiki.spec);
  }
  const touched = (ctx.state.data.wikiTouched as string[] | undefined) ?? [];
  if (touched.length > 0) {
    const shown = touched.slice(0, 5).join(", ");
    const more = touched.length > 5 ? ` (+${touched.length - 5})` : "";
    appendLog(root, "edit", `run ${ctx.state.runId} atualizou ${shown}${more}`);
    entries.push(...touched);
  }
  refreshIndex(root);
  ctx.log.emit("wiki_closeout", { logged: entries });
}

// ---------- DOCUMENT e ARCHIVE (SPEC-0016 D5/L4) ----------

/** Run com `--spec` num workflow que fecha a spec: passa por DOCUMENT e ARCHIVE antes do DONE. */
export function closesSpec(ctx: Pick<Ctx, "state">): string | null {
  return wikiRunOf(ctx)?.spec ?? null;
}

/** O run em andamento como linha da página da feature. Prevê o report.json final (desfecho
 *  `completed`, fases até ARCHIVE): o ARCHIVE não chama LLM, então custo e eventos já são os
 *  finais e o `hx wiki feature --check` aprova a página logo depois do run. */
function currentRun(ctx: Ctx): RunRecord {
  const phases = ctx.state.history.filter((h) => !h.resumedFrom).map((h) => h.phase);
  for (const p of ["DOCUMENT", "ARCHIVE"]) if (!phases.includes(p)) phases.push(p);
  const spend = ctx.spend.toJSON();
  const review = ctx.state.data.reviewStatus;
  return {
    runId: ctx.state.runId,
    outcome: "completed",
    phases,
    correctionLoops: ctx.state.correctionLoops,
    review: typeof review === "string" ? review : null,
    usd: Number(spend.usdEquivalent ?? spend.usd ?? 0) || 0,
    baseCommit: wikiRunOf(ctx)?.baseCommit ?? null,
    ...runEvents(ctx.runDir),
  };
}

function featureOpts(ctx: Ctx) {
  return { runsDir: ctx.cfg.runsDir, current: currentRun(ctx) };
}

/** DOCUMENT, 1º passo: gera a página (blocos de runs e git) para o agente ler. */
export function featureDraft(ctx: Ctx): { path: string; content: string } {
  const spec = closesSpec(ctx);
  if (!spec) throw new Error("DOCUMENT sem --spec");
  const r = writeFeature(ctx.cfg.projectRoot, spec, featureOpts(ctx));
  ctx.state.data.featurePath = r.path;
  return { path: r.path, content: r.content };
}

/** DOCUMENT, 2º passo: grava as três seções do agente na página. */
export function featureDocument(ctx: Ctx, sections: AgentSections): string {
  const spec = closesSpec(ctx);
  if (!spec) throw new Error("DOCUMENT sem --spec");
  const r = writeFeature(ctx.cfg.projectRoot, spec, { ...featureOpts(ctx), sections });
  ctx.state.data.featurePath = r.path;
  ctx.state.data.featureSections = sections;
  ctx.log.emit("feature_documented", { spec, path: r.path, sections: Object.keys(sections) });
  return r.path;
}

/** ARCHIVE: status `implementada (feature: …; commit X)`, CHANGELOG sob `[Unreleased]`,
 *  log da wiki, blocos renovados e o fechamento da wiki. */
export function featureArchive(ctx: Ctx): void {
  const specId = closesSpec(ctx);
  if (!specId) throw new Error("ARCHIVE sem --spec");
  const root = ctx.cfg.projectRoot;
  const spec = loadDocs(root).find((d) => d.kind === "spec" && d.id === specId);
  if (!spec) throw new Error(`${specId} não existe em docs/spec/`);
  const feature =
    (ctx.state.data.featurePath as string | undefined) ??
    `docs/features/${spec.path.split("/").pop()}`;
  const sha =
    defaultGit(root)(["rev-parse", "--short", "HEAD"])?.trim() ||
    wikiRunOf(ctx)?.baseCommit?.slice(0, 7) ||
    "?";
  const key = spec.statusKey === "parcial" ? "parcial" : "implementada";
  setSpecStatus(root, spec, archivedStatus(key, feature, sha));

  const sections = (ctx.state.data.featureSections as AgentSections | undefined) ?? {};
  const title = (spec.title ?? specId).replace(/^SPEC-\d{4}\s*[:—–-]\s*/, "");
  const entry = parseChangelogEntry(sections["Entrada de changelog"] ?? "", title);
  if (!entry.line.includes(specId)) entry.line = `${entry.line.replace(/\.$/, "")} (${specId}).`;
  appendChangelog(root, entry);
  appendLog(
    root,
    "spec",
    `${specId} arquivada: ${feature}; CHANGELOG [Unreleased] ${entry.category} (run ${ctx.state.runId})`,
  );
  writeFeature(root, specId, featureOpts(ctx));
  ctx.log.emit("spec_archived", { spec: specId, feature, commit: sha, changelog: entry.category });
  wikiCloseout(ctx);
}
