// SPEC-0015 D2/G1/G2: o relatório do run (report.json) decide se há PR e vira o corpo dele.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { assertRunId } from "../workflows/runner.ts";
import { GithubError } from "./gh.ts";

/**
 * O que o PR lê do report.json — um subconjunto comum ao `RunSummary` (workflow) e ao
 * `AgenticSummary` (`--agentic`). Campos ausentes ficam fora do corpo.
 */
export interface RunReport {
  runId: string;
  outcome: string;
  validation?: string | null;
  review?: { status: string };
  phases?: string[];
  spend?: Record<string, unknown>;
  warnings?: string[];
  finalMessage?: string;
  runDir?: string;
}

/** Desfechos que significam "portões verdes e trabalho entregue" (implement e agentic). */
const DELIVERED = new Set(["completed", "completed_unreviewed"]);

/** Lê `.ai/runs/<runId>/report.json`; run inexistente ou ainda sem report é erro de uma linha. */
export function loadRunReport(runsDir: string, runId: string): RunReport {
  try {
    assertRunId(runId);
  } catch (e) {
    throw new GithubError((e as Error).message);
  }
  const path = join(runsDir, runId, "report.json");
  if (!existsSync(path)) {
    throw new GithubError(`run ${runId} sem report.json (${path}): o run terminou?`);
  }
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as RunReport;
    return { ...parsed, runId: parsed.runId ?? runId, runDir: join(runsDir, runId) };
  } catch {
    throw new GithubError(`report.json inválido em ${path}`);
  }
}

/** A tarefa do run, do `run_start`/`agentic_run_start` do events.jsonl (undefined se não houver). */
export function runTask(runDir: string | undefined): string | undefined {
  if (!runDir) return undefined;
  const path = join(runDir, "events.jsonl");
  if (!existsSync(path)) return undefined;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.includes("run_start")) continue;
    try {
      const rec = JSON.parse(line) as { kind?: string; task?: unknown };
      if ((rec.kind === "run_start" || rec.kind === "agentic_run_start") && rec.task) {
        return String(rec.task);
      }
    } catch {
      // linha truncada: segue para a próxima
    }
  }
  return undefined;
}

/**
 * SPEC-0015 G1/D2: sem portões verdes não há PR. Verde = desfecho entregue e nenhum portão
 * `FALHOU` no resumo de validação. Devolve o motivo da recusa, ou undefined se pode abrir.
 */
export function refusalFromReport(report: RunReport): string | undefined {
  if (!DELIVERED.has(report.outcome)) {
    return `o run ${report.runId} terminou em '${report.outcome}' (portões não verdes): PR recusado`;
  }
  if (report.validation?.includes("FALHOU")) {
    return `o run ${report.runId} tem portão vermelho (${report.validation}): PR recusado`;
  }
  return undefined;
}

/** Referência à issue no PR (SPEC-0015 D3): `Closes #n` só com `--close`, senão `Refs #n`. */
export interface IssueRef {
  number: number;
  close: boolean;
}

/** Título do PR: o da issue, senão a primeira linha útil da tarefa (sem cabeçalho markdown). */
export function prTitle(report: RunReport, opts: { task?: string; issueTitle?: string }): string {
  if (opts.issueTitle?.trim()) return opts.issueTitle.trim().slice(0, 200);
  const line = (opts.task ?? "")
    .split("\n")
    .map((l) => l.replace(/^#+\s*/, "").trim())
    .find((l) => l !== "" && !/^(objetivo|goal)$/i.test(l));
  return (line ?? `hx run ${report.runId}`).slice(0, 200);
}

/** Resumo do report (desfecho, portões, revisão, critérios): o que o `pr-writer` lê do run. */
export function reportSummary(report: RunReport): string {
  return reportLines(report).join("\n");
}

function reportLines(report: RunReport): string[] {
  const lines: string[] = [`## Relatório do run \`${report.runId}\``, ""];
  lines.push(`- **Desfecho:** ${report.outcome}`);
  if (report.validation) lines.push(`- **Portões:** ${report.validation}`);
  if (report.review?.status) lines.push(`- **Revisão:** ${report.review.status}`);
  if (report.phases?.length) lines.push(`- **Fases:** ${report.phases.join(" → ")}`);
  const usd = report.spend?.usdEquivalent ?? report.spend?.usd;
  if (typeof usd === "number") lines.push(`- **Custo:** US$ ${usd.toFixed(4)}`);
  if (report.warnings?.length) lines.push(`- **Avisos:** ${report.warnings.join(", ")}`);
  if (report.finalMessage?.trim()) {
    lines.push("", "## Critérios e evidência", "", report.finalMessage.trim());
  }
  return lines;
}

/** Corpo do PR (pt-BR: saída para humano): relatório, mensagem final, tarefa e referência. */
export function prBody(
  report: RunReport,
  opts: { task?: string; issue?: IssueRef; draft?: boolean } = {},
): string {
  const lines = reportLines(report);
  if (opts.task?.trim()) {
    lines.push("", "<details><summary>Tarefa</summary>", "", opts.task.trim(), "", "</details>");
  }
  if (opts.issue) {
    lines.push("", `${opts.issue.close ? "Closes" : "Refs"} #${opts.issue.number}`);
  }
  const how = opts.draft === false ? "Aberto" : "Aberto como rascunho";
  lines.push("", "---", `${how} pelo hx a partir do run \`${report.runId}\`.`);
  return `${lines.join("\n")}\n`;
}
