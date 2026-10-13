// decisão: ADR-0043
// Ledger por critério da revisão do `implement`: cada REVIEW com ledger grava, por critério, o
// veredito e a evidência da rodada (em `state.data.reviewLedger`, que vai ao `state.json` e
// sobrevive ao `hx resume`). Daqui saem o contexto da re-revisão por delta, a seção do handoff
// do CORRECT e a regra de progresso do CORRECT_CHECK (rodadas seguem enquanto o conjunto que
// falha encolhe; parado, escala uma vez ao `models.strong` e depois `halted_no_progress`).
import {
  type CriterionStatus,
  type CriterionVerdict,
  type LedgerLine,
  failingCriteria,
} from "../prompts/review.ts";
import type { RunState } from "./types.ts";

/** Uma revisão com ledger. */
export interface LedgerRound {
  /** Número da revisão no run (1 = a primeira REVIEW). */
  round: number;
  approved: boolean;
  /** Ids que falham (unmet/partial), na ordem do ledger. */
  failing: string[];
  total: number;
  /** Árvore (`git write-tree`) do working tree revisado; `null` sem git. */
  ref: string | null;
}

export interface CriterionEntry {
  round: number;
  verdict: CriterionStatus;
  evidence: string;
}

export interface ReviewLedger {
  rounds: LedgerRound[];
  /** Por critério, o histórico de vereditos nas revisões com ledger. */
  criteria: Record<string, CriterionEntry[]>;
}

/** Desfecho do CORRECT_CHECK quando o conjunto que falha não encolhe. */
export const HALTED_NO_PROGRESS = "halted_no_progress";

export function ledgerOf(state: RunState): ReviewLedger {
  const v = state.data.reviewLedger as ReviewLedger | undefined;
  return v && Array.isArray(v.rounds) && v.criteria ? v : { rounds: [], criteria: {} };
}

/** Número desta revisão (conta toda REVIEW do run, com ou sem ledger). */
export function nextReviewRound(state: RunState): number {
  const n = (typeof state.data.reviewRound === "number" ? state.data.reviewRound : 0) + 1;
  state.data.reviewRound = n;
  return n;
}

/** Grava uma revisão com ledger. */
export function recordReview(
  state: RunState,
  entry: {
    round: number;
    approved: boolean;
    criteria: readonly CriterionVerdict[];
    ref: string | null;
  },
): LedgerRound {
  const ledger = ledgerOf(state);
  const failing = failingCriteria(entry.criteria).map((c) => c.id);
  const round: LedgerRound = {
    round: entry.round,
    approved: entry.approved,
    failing,
    total: entry.criteria.length,
    ref: entry.ref,
  };
  ledger.rounds.push(round);
  for (const c of entry.criteria) {
    const history = ledger.criteria[c.id] ?? [];
    history.push({ round: entry.round, verdict: c.verdict, evidence: c.evidence });
    ledger.criteria[c.id] = history;
  }
  state.data.reviewLedger = ledger;
  return round;
}

/** Revisões seguidas (com ledger) em que `id` falha, contando da última para trás. */
function streak(ledger: ReviewLedger, id: string): { rounds: number; since: number | null } {
  let rounds = 0;
  let since: number | null = null;
  for (let i = ledger.rounds.length - 1; i >= 0; i--) {
    const r = ledger.rounds[i] as LedgerRound;
    if (!r.failing.includes(id)) break;
    rounds += 1;
    since = r.round;
  }
  return { rounds, since };
}

/** O ledger da última revisão, linha a linha, com há quantas rodadas cada critério falha. */
export function lastLedgerLines(state: RunState): LedgerLine[] {
  const ledger = ledgerOf(state);
  const last = ledger.rounds.at(-1);
  if (!last) return [];
  const lines: LedgerLine[] = [];
  for (const [id, history] of Object.entries(ledger.criteria)) {
    const entry = history.at(-1);
    if (!entry || entry.round !== last.round) continue;
    const s = streak(ledger, id);
    lines.push({
      id,
      verdict: entry.verdict,
      evidence: entry.evidence,
      failingRounds: s.rounds,
      since: s.since,
    });
  }
  return lines;
}

/**
 * Seção do handoff do CORRECT (texto para o modelo): os critérios que falham na última revisão,
 * há quantas rodadas e a evidência do revisor. `""` sem ledger ou sem falha.
 */
export function failingSection(state: RunState): string {
  const open = lastLedgerLines(state).filter((l) => l.verdict !== "met");
  if (open.length === 0) return "";
  return [
    "## Failing criteria",
    "The reviewer's ledger marks these criteria as not met; fix each one at its root cause. A criterion failing for several reviews means the previous approach did not work: change the approach, not the wording.",
    ...open.map((l) => {
      const n = l.failingRounds === 1 ? "1 review" : `${l.failingRounds} reviews`;
      return `- ${l.id} (${l.verdict}, failing for ${n}): ${l.evidence}`;
    }),
  ].join("\n");
}

/** Resumo para o evento `review_ledger` e o observatório. */
export function ledgerSummary(state: RunState): Record<string, unknown> | null {
  const ledger = ledgerOf(state);
  const last = ledger.rounds.at(-1);
  if (!last) return null;
  const lines = lastLedgerLines(state).filter((l) => l.verdict !== "met");
  const oldest = [...lines].sort((a, b) => b.failingRounds - a.failingRounds)[0];
  return {
    round: last.round,
    approved: last.approved,
    total: last.total,
    failing: last.failing,
    ...(oldest
      ? { oldest: { id: oldest.id, rounds: oldest.failingRounds, since: oldest.since } }
      : {}),
  };
}

export type ProgressDecision =
  | { kind: "progress" }
  | { kind: "stall"; failing: string[]; reason: string };

/**
 * Regra de progresso (ADR-0043), avaliada no CORRECT_CHECK que vem de uma REVIEW com ledger:
 * segue enquanto o número de critérios que falham cai estritamente em relação à revisão com
 * ledger anterior. Sem queda (mesmo conjunto, ou outro do mesmo tamanho ou maior) é parada.
 */
export function progressDecision(state: RunState): ProgressDecision {
  // Só revisões que reprovaram pelo ledger: uma aprovada pelo revisor e barrada por um passe
  // (ADR-0032) não tem conjunto que falha a comparar.
  const rejected = ledgerOf(state).rounds.filter((r) => !r.approved);
  const last = rejected.at(-1);
  const prev = rejected.at(-2);
  if (!last || !prev) return { kind: "progress" };
  if (last.failing.length < prev.failing.length) return { kind: "progress" };
  const lines = lastLedgerLines(state).filter((l) => l.verdict !== "met");
  const named = lines.map((l) => `${l.id} (desde a revisão ${l.since ?? last.round})`).join(", ");
  return {
    kind: "stall",
    failing: last.failing,
    reason: `sem progresso entre as revisões ${prev.round} e ${last.round}: ${prev.failing.length} → ${last.failing.length} critério(s) falhando; ainda falham ${named || "(nenhum)"}`,
  };
}

/** A revisão que acabou de rodar gravou ledger e reprovou por ele? */
export function rejectedByLedger(state: RunState): boolean {
  const last = ledgerOf(state).rounds.at(-1);
  return last !== undefined && last.round === state.data.reviewRound && !last.approved;
}
