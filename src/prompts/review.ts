// Pedido ao revisor independente e leitura do veredito (.ai/PROMPTING.md, tokens de protocolo).
// O revisor responde APPROVED/REJECTED na 1ª linha; o legado APROVADO/REPROVADO segue aceito.
import { taskBlock } from "./run-context.ts";

const VERDICTS: Record<string, boolean> = {
  APPROVED: true,
  APROVADO: true,
  REJECTED: false,
  REPROVADO: false,
};

/**
 * Veredito da 1ª linha da resposta: `true` aprovado, `false` reprovado, `null` sem veredito.
 * Markdown em volta ("**REJECTED**", "# APPROVED") é limpo antes; casa pelo prefixo.
 */
export function parseVerdict(output: string): boolean | null {
  const first = (output.trim().split("\n")[0] ?? "").replace(/[*_#`>\s]/g, "").toUpperCase();
  for (const [token, approved] of Object.entries(VERDICTS)) {
    if (first.startsWith(token)) return approved;
  }
  return null;
}

/**
 * ADR-0043: formato do ledger por critério (texto para o modelo) — bloco cercado `criteria` no
 * fim da resposta, uma linha JSON por critério. Lido por `parseLedger`.
 */
export const LEDGER_FORMAT = [
  "End your answer with the criteria ledger: a fenced block opened with ```criteria and closed with ```, holding one JSON object per line and nothing else:",
  '{"id": "<criterion #>", "verdict": "met" | "unmet" | "partial", "evidence": "<file:line and what it shows>"}',
  "Write one line per criterion of <task> (when <task> has no Criteria table, number the items of your step 1 list C1, C2, …) and one line with id S1, S2, … per blocking finding of step 3. Each unmet or partial line names in `evidence` the file:line of what is missing or wrong: the orchestrator discards an unmet or partial line without a file:line, and that point then does not block the change. The first line is REJECTED exactly when a ledger line is unmet or partial.",
].join("\n");

const STEPS = [
  "Review steps:",
  "1. Read <task> and list what it asks for (its `Criteria` table, when it has one). Done when every requested item is on your list.",
  "2. Check each item against the diff above (it already includes new files), and read the files and tests its `How to verify` names. Done when each item is met (file:line evidence) or not met; an item with no file:line evidence is not met.",
  "3. Look for what the gates in <run_context> would not catch: behaviour removed, changes beyond the task, unhandled error paths, a criterion marked done without evidence. The gates already passed; do not rerun them. Done when each finding has a file:line.",
  "",
  "Answer format: the first line is exactly APPROVED or REJECTED, with nothing else on it. Below it, the justification in Brazilian Portuguese (the operator reads it). On REJECTED, list each problem with file:line and what must change: these notes go verbatim to the implementing agent.",
  "",
  LEDGER_FORMAT,
].join("\n");

/**
 * SPEC-0013 Q57.3 (A63): arquivos novos (não rastreados) que o revisor vê à parte do diff,
 * para recusar os que a tarefa não pede. Vazio quando não há arquivo novo.
 */
export function newFilesBlock(files: readonly string[]): string {
  if (files.length === 0) return "";
  return [
    "## New untracked files",
    "This change adds these files (their content is in the diff above):",
    ...files.map((f) => `- ${f}`),
    "Reject any new file the task does not need: scratch or exploratory tests, debug scripts, temporary dumps, logs. Name each one in your notes so the agent deletes it.",
  ].join("\n");
}

// Q57.3: nome de arquivo de depuração/rascunho (aviso determinístico, não reprova sozinho).
const STRAY = [
  /(^|\/)(scratch|tmp|temp|debug)([._-][^/]*)?$/i,
  /(^|\/)(tmp|temp)\//i,
  /\.(log|tmp)$/i,
];

export function isStrayFile(path: string): boolean {
  return STRAY.some((re) => re.test(path));
}

/** Mensagem ao revisor: tarefa, blocos extras (UI, guia, impacto na wiki), diff e os passos. */
export function reviewRequest(task: string, blocks: readonly (string | undefined)[]): string {
  return [taskBlock(task), ...blocks.filter((b): b is string => Boolean(b?.trim())), STEPS].join(
    "\n\n",
  );
}

// ---------- ADR-0043: ledger por critério ----------

/** Veredito de um critério no ledger do revisor. */
export type CriterionStatus = "met" | "unmet" | "partial";

export interface CriterionVerdict {
  id: string;
  verdict: CriterionStatus;
  /** `arquivo:linha …`; obrigatório (com um `arquivo:linha`) quando não é `met`. */
  evidence: string;
}

const STATUSES: ReadonlySet<string> = new Set(["met", "unmet", "partial"]);
const FENCE = /```[ \t]*criteria[^\n]*\n([\s\S]*?)```/gi;

function verdictOf(value: unknown): CriterionVerdict | null {
  if (typeof value !== "object" || value === null) return null;
  const rec = value as Record<string, unknown>;
  const id = typeof rec.id === "string" || typeof rec.id === "number" ? String(rec.id).trim() : "";
  const verdict = typeof rec.verdict === "string" ? rec.verdict.trim().toLowerCase() : "";
  if (id === "" || !STATUSES.has(verdict)) return null;
  const evidence = typeof rec.evidence === "string" ? rec.evidence.trim() : "";
  return { id, verdict: verdict as CriterionStatus, evidence };
}

function ledgerItems(body: string): unknown[] {
  if (body.startsWith("[")) {
    try {
      const arr = JSON.parse(body) as unknown;
      if (Array.isArray(arr)) return arr;
    } catch {
      // segue linha a linha
    }
  }
  const items: unknown[] = [];
  for (const line of body.split("\n")) {
    const text = line.trim().replace(/,$/, "");
    if (!text.startsWith("{")) continue;
    try {
      items.push(JSON.parse(text) as unknown);
    } catch {
      // linha ilegível fica fora do ledger
    }
  }
  return items;
}

/**
 * Ledger do último bloco ```criteria da resposta (uma linha JSON por critério, ou um array
 * JSON). Linha ilegível é ignorada; id repetido fica com a última linha. `null` sem bloco:
 * revisor legado, só APPROVED/REJECTED e notas.
 */
export function parseLedger(output: string): CriterionVerdict[] | null {
  const body = [...output.matchAll(FENCE)].at(-1)?.[1];
  if (body === undefined) return null;
  const byId = new Map<string, CriterionVerdict>();
  for (const item of ledgerItems(body.trim())) {
    const v = verdictOf(item);
    if (v) byId.set(v.id, v);
  }
  return [...byId.values()];
}

/** Evidência válida: cita ao menos um `arquivo:linha` (`src/a.ts:12`, `Makefile:3`). */
export function hasEvidence(evidence: string): boolean {
  return /[A-Za-z0-9_][\w./-]*:\d+/.test(evidence);
}

/** Critérios que reprovam (`unmet`/`partial`). */
export function failingCriteria(criteria: readonly CriterionVerdict[]): CriterionVerdict[] {
  return criteria.filter((c) => c.verdict !== "met");
}

/** Reprovações sem `arquivo:linha`: inválidas (ADR-0043). */
export function unevidenced(criteria: readonly CriterionVerdict[]): CriterionVerdict[] {
  return failingCriteria(criteria).filter((c) => !hasEvidence(c.evidence));
}

/**
 * Pedido de conserto da saída do revisor (texto para o modelo), uma vez só: o ledger reprovou
 * sem evidência, ou o veredito não bate com o ledger.
 */
export function ledgerRepairRequest(previous: string, ids: readonly string[]): string {
  const what = ids.length
    ? `these lines are unmet or partial without a file:line in \`evidence\`: ${ids.join(", ")}`
    : "the first line and the ledger disagree (REJECTED with every line met, or APPROVED with a line unmet or partial)";
  return [
    `Your previous review answer is below. Its criteria ledger is invalid: ${what}.`,
    "Fix the answer: give each unmet or partial line the file:line that shows what is missing or wrong, reading the code again where you need to; a line you cannot back with a file:line becomes met. Then make the first line agree with the ledger: REJECTED exactly when a line is unmet or partial.",
    "Reply with the whole corrected answer in the same format: first line, justification, criteria ledger.",
    "",
    "<previous_answer>",
    previous.trim(),
    "</previous_answer>",
  ].join("\n");
}

const RANK: Record<CriterionStatus, number> = { met: 0, partial: 1, unmet: 2 };

/**
 * ADR-0043, painel de dois juízes: um critério falha se qualquer juiz o reprova com evidência;
 * vale o pior veredito, e as evidências de quem reprovou vão juntas, com o juiz na frente.
 */
export function mergeLedgers(
  judges: readonly { judge: string; criteria: readonly CriterionVerdict[] }[],
): CriterionVerdict[] {
  const out = new Map<string, CriterionVerdict>();
  for (const { judge, criteria } of judges) {
    for (const c of criteria) {
      const cur = out.get(c.id);
      const tagged = c.verdict === "met" ? c.evidence : `[${judge}] ${c.evidence}`;
      if (!cur || (cur.verdict === "met" && c.verdict !== "met")) {
        out.set(c.id, { ...c, evidence: tagged });
      } else if (c.verdict !== "met") {
        const verdict = RANK[c.verdict] > RANK[cur.verdict] ? c.verdict : cur.verdict;
        out.set(c.id, { id: c.id, verdict, evidence: `${cur.evidence}; ${tagged}` });
      }
    }
  }
  return [...out.values()];
}

/** Linha de um critério no contexto do revisor e no handoff do CORRECT. */
export interface LedgerLine extends CriterionVerdict {
  /** Revisões seguidas em que falha até a última (0 = atendido na última). */
  failingRounds: number;
  /** Revisão desde a qual falha sem parar; `null` quando atendido. */
  since: number | null;
}

function ledgerLine(l: LedgerLine): string {
  const since = l.since !== null ? ` (failing since review ${l.since})` : "";
  return `- ${l.id}: ${l.verdict}${since}: ${l.evidence || "no evidence given"}`;
}

/**
 * ADR-0043, re-revisão por delta (texto para o modelo): o ledger anterior e o diff desde a
 * revisão anterior, com a ordem de confirmar primeiro o que falhava.
 */
export function reReviewBlock(round: number, lines: readonly LedgerLine[], delta: string): string {
  const open = lines.filter((l) => l.verdict !== "met");
  const met = lines.filter((l) => l.verdict === "met");
  return [
    `## Re-review (review ${round} of this run)`,
    "The previous review rejected the change and the implementing agent corrected it. The previous ledger, failing lines first:",
    ...open.map(ledgerLine),
    ...met.map(ledgerLine),
    "",
    "### Diff since the previous review",
    delta.trim() === "" ? "(no change since the previous review)" : delta,
    "",
    "Re-review steps (for the lines above they replace steps 1 and 2 below):",
    "1. Confirm each previously unmet or partial line first, against the current code. Done when each one is met with the file:line that now delivers it, or still unmet or partial with the file:line of what is missing.",
    "2. Regression pass, short: for each line met before, check whether the diff since the previous review touches the code that delivers it. Done when every touched line is confirmed met or flagged with the file:line the delta broke; a met line the delta does not touch stays met with its previous evidence.",
    "3. Your ledger still lists every line, the confirmed ones included.",
  ].join("\n");
}
