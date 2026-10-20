// Nome curto e legível de um run (como o Claude Code titula as sessões): a lista do observatório,
// o `hx_runs` e o `hx stats` mostram o nome em vez do id e da tarefa longa. Determinístico por
// padrão (sem LLM, sem custo, Carta C5/C6): deriva da tarefa. `[naming] model` troca pelo título
// de um modelo (src/orchestrator/run-naming.ts); `hx runs rename` grava um nome manual.
// Quem lê, nesta ordem: o último `run_named` do events.jsonl > `name` do report > derivado da tarefa.
// paridade: observatorio/src/sources/run-name.ts (mesma derivação; teste de paridade no hx).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type RunNameSource = "task-file" | "issue" | "goal" | "text" | "llm" | "manual";

export interface RunName {
  name: string;
  source: RunNameSource;
}

/** Teto do nome, `…` incluso: cabe numa coluna estável da lista. */
export const RUN_NAME_MAX = 48;
/** Nome de um run sem tarefa (não deve acontecer; a lista não fica com linha vazia). */
export const UNTITLED_RUN = "untitled run";

// Títulos de seção do formato TAREFA (docs/templates/TAREFA.md) não descrevem a tarefa.
const SECTIONS = new Set([
  "goal",
  "context",
  "scope",
  "criteria",
  "done when",
  "report",
  "objetivo",
  "contexto",
  "escopo",
  "criterios",
  "pronto quando",
  "relatorio",
  "operator note",
]);
const GOAL = new Set(["goal", "objetivo"]);
const fold = (t: string): string => t.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
const HEADING = /^#{1,6}\s*(.*)$/;
// `.ai/tasks/t73-testes-visuais.md`, `docs/tarefas/F4-evals.md`, `tasks/x.md`.
const TASK_FILE = /(?:^|[\s`'"(\[])(?:[\w.~-]+\/)*(?:tasks?|tarefas?)\/([\w][\w.-]*?)\.md\b/i;
const ISSUE = /^\s*(?:Resolve GitHub issue #\d+:|Title:)\s*(.+)$/m;

/** Uma linha só, sem marcação Markdown que só polui um título. */
function plain(text: string): string {
  return text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`]{1,3}([^*_`]+)[*_`]{1,3}/g, "$1")
    .replace(/`/g, "")
    .replace(/^\s*(?:[-*+>]|\d+[.)])\s+/, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Primeira frase (ponto, `!` ou `?` seguido de espaço); `t73.md` não corta. */
function firstSentence(text: string): string {
  const m = /^(.+?[.!?])(?=\s|$)/.exec(text);
  return m?.[1] ?? text;
}

/**
 * Palavras que não fecham um nome: um corte que termina nelas soa interrompido ("Limite mensal
 * da"). Tiradas do fim depois do corte.
 */
const DANGLING = new Set([
  "a",
  "o",
  "as",
  "os",
  "um",
  "uma",
  "de",
  "do",
  "da",
  "dos",
  "das",
  "em",
  "no",
  "na",
  "nos",
  "nas",
  "para",
  "por",
  "pelo",
  "pela",
  "com",
  "sem",
  "e",
  "ou",
  "ao",
  "à",
  "que",
  "the",
  "of",
  "for",
  "to",
  "and",
  "or",
  "an",
  "in",
  "on",
  "with",
  "by",
  "at",
  "from",
]);

/**
 * Limpa e corta em `max` caracteres numa fronteira de palavra, sem `…` e sem ponto final: o nome
 * tem de fazer sentido sozinho, então o corte tira também as palavras soltas do fim ("de", "the").
 * Uma palavra só maior que `max` é cortada nela. Também serve ao nome manual e ao do modelo.
 */
export function clipRunName(raw: string, max = RUN_NAME_MAX): string {
  const s = raw
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.\s]+$/, "");
  if ([...s].length <= max) return s;
  const words = s.split(" ");
  const kept: string[] = [];
  for (const w of words) {
    const next = kept.length ? `${kept.join(" ")} ${w}` : w;
    if ([...next].length > max) break;
    kept.push(w);
  }
  if (kept.length === 0) return [...s].slice(0, max).join("");
  while (kept.length > 1 && DANGLING.has((kept[kept.length - 1] ?? "").toLowerCase())) kept.pop();
  return kept.join(" ").replace(/[\s,;:.(\-–—]+$/, "");
}

/** `t73-testes-visuais` → `t73 testes visuais`. */
function humanize(slug: string): string {
  return slug.replace(/[-_.]+/g, " ").trim();
}

interface Lines {
  /** Primeira linha com texto que não é título de seção TAREFA. */
  headline: string;
  /** O `headline` veio de um título (`# T56: …`): o autor já deu nome à tarefa. */
  titled: boolean;
  /** Primeiro parágrafo depois de `## Goal`, se houver. */
  goal: string;
}

function scan(task: string): Lines {
  const lines = task.split("\n");
  let headline = "";
  let titled = false;
  let goal = "";
  for (let i = 0; i < lines.length; i++) {
    const trimmed = (lines[i] ?? "").trim();
    if (!trimmed) continue;
    const h = HEADING.exec(trimmed);
    if (h) {
      const title = (h[1] ?? "").trim();
      if (!goal && GOAL.has(fold(title))) {
        const para: string[] = [];
        for (let j = i + 1; j < lines.length; j++) {
          const t = (lines[j] ?? "").trim();
          if (HEADING.test(t)) break;
          if (!t) {
            if (para.length) break;
            continue;
          }
          para.push(t);
        }
        goal = plain(para.join(" "));
      }
      if (!title || SECTIONS.has(fold(title))) continue;
      if (!headline) {
        headline = plain(title);
        titled = true;
      }
      continue;
    }
    if (!headline) headline = plain(trimmed);
  }
  return { headline, titled, goal };
}

/**
 * Nome determinístico de um run a partir da tarefa: arquivo de tarefa citado no começo
 * (`.ai/tasks/<slug>.md` → slug humanizado), título da issue (`--issue N`), título próprio da
 * tarefa (`# T56: …`), primeira frase do `## Goal` de uma TAREFA, ou a primeira linha com texto.
 * Sempre uma linha, ≤ `RUN_NAME_MAX`.
 */
export function deriveRunName(task: string): RunName {
  const { headline, titled, goal } = scan(String(task ?? ""));
  const lead = goal ? firstSentence(goal) : headline;
  const file = TASK_FILE.exec(lead) ?? (goal ? null : TASK_FILE.exec(headline));
  if (file?.[1]) {
    const name = clipRunName(humanize(file[1]));
    if (name) return { name, source: "task-file" };
  }
  const issue = ISSUE.exec(String(task ?? ""));
  if (issue?.[1] && /GitHub issue #\d+/.test(String(task))) {
    const name = clipRunName(plain(issue[1]));
    if (name) return { name, source: "issue" };
  }
  if (titled) {
    const name = clipRunName(headline);
    if (name) return { name, source: "text" };
  }
  if (goal) {
    const name = clipRunName(firstSentence(goal));
    if (name) return { name, source: "goal" };
  }
  const name = clipRunName(headline);
  return { name: name || UNTITLED_RUN, source: "text" };
}

const SOURCES: ReadonlySet<string> = new Set([
  "task-file",
  "issue",
  "goal",
  "text",
  "llm",
  "manual",
]);

/** `{name, source}` válido de um registro qualquer (evento, report, linha do índice). */
export function runNameOf(rec: Record<string, unknown> | null | undefined): RunName | null {
  if (!rec || typeof rec.name !== "string" || !rec.name.trim()) return null;
  const raw = rec.nameSource ?? rec.source;
  const source = typeof raw === "string" && SOURCES.has(raw) ? (raw as RunNameSource) : "text";
  return { name: rec.name, source };
}

/** Nome manual (`hx runs rename`) gravado na pasta do run: vence o derivado e o do modelo. */
export const NAME_OVERRIDE_FILE = "name.json";

export function readNameOverride(runDir: string): RunName | null {
  const path = join(runDir, NAME_OVERRIDE_FILE);
  if (!existsSync(path)) return null;
  try {
    const rec = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    return runNameOf({ name: rec.name, nameSource: "manual" });
  } catch {
    return null;
  }
}

/**
 * Nome de um run lido do disco: o último `run_named` (inclui o manual e o do modelo), o do report,
 * ou o derivado da tarefa do evento de início (run antigo, de antes dos nomes).
 */
export function resolveRunName(
  events: Record<string, unknown>[],
  report: Record<string, unknown> | null,
): RunName & { derived: boolean } {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e?.kind !== "run_named") continue;
    const n = runNameOf(e);
    if (n) return { ...n, derived: false };
  }
  const fromReport = runNameOf(report);
  if (fromReport) return { ...fromReport, derived: false };
  const start = events.find((e) => e.kind === "run_start" || e.kind === "agentic_run_start");
  return { ...deriveRunName(typeof start?.task === "string" ? start.task : ""), derived: true };
}
