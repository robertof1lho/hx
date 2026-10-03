// Cola entre o orquestrador e a wiki (ADR-0020). As fases dos workflows chamam estas funções;
// toda a lógica está em src/wiki/. Sem wiki na run (`state.data.wiki` ausente), tudo é no-op.
import { relative } from "node:path";
import { type GateResult, ValidationReport } from "../validation/gates.ts";
import { loadDocs } from "../wiki/docs.ts";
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
  "Impacto na wiki desconhecido: o git não respondeu nesta run, então não há lista de arquivos alterados. Confira à mão se alguma página de docs/ descreve o que mudou.";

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
