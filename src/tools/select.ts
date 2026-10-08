// Best-of-N (R2 do desenho dos juízes; ADR-0032): peças puras da seleção de `spawn_team` com
// `select: "best"`. Os candidatos que passaram nos portões recebem ids neutros embaralhados; o
// `selection-judge` é chamado duas vezes com a ordem trocada, e só um vencedor igual nas duas
// vale (viés de posição de até 14 p.p. nos juízes LLM). Discordância ou `NONE` não aplica nada.
// decisão: ADR-0032
import { taskBlock } from "../prompts/run-context.ts";

export const SELECTION_JUDGE = "selection-judge";
/** Diretório das sondas do juiz dentro de cada candidato; some com o diretório de juízo. */
export const PROBE_DIR = "hx-probes";

/** PRNG determinístico (mulberry32): embaralhamento reproduzível nos testes. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher–Yates sobre uma cópia. */
export function shuffle<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

/** Um candidato como o juiz o vê: id neutro, diretório, patch e portões. Sem autor. */
export interface JudgedCandidate {
  id: string;
  /** Relativo ao diretório de juízo (a raiz das ferramentas do juiz). */
  dir: string;
  patchFile: string;
  gates: string;
}

/** Tarefa do juiz (inglês: texto entre agentes). A ordem da lista é a desta chamada. */
export function selectionRequest(
  task: string,
  base: string,
  candidates: readonly JudgedCandidate[],
): string {
  const lines = candidates.map(
    (c) =>
      `- ${c.id}: directory ${c.dir}/, patch ${c.patchFile}, gates passed (${c.gates.replace(/\s+/g, " ").slice(0, 200)})`,
  );
  return [
    taskBlock(task),
    "## Context (from the orchestrator)",
    `Base: ${base} (the commit every candidate started from)`,
    `Scratch: ${PROBE_DIR}/ inside each candidate directory (for example ${candidates[0]?.dir ?? "C1"}/${PROBE_DIR}/); everything there is deleted after your decision.`,
    "Candidates: each one already passed the validation gates, run by the orchestrator in its own directory. Candidates carry no author, model or report, and the order of this list carries no meaning.",
    lines.join("\n"),
  ].join("\n\n");
}

export interface SelectionOutput {
  winner: string;
  ranking: string[];
  confidence: string;
  decidedBy: string;
}

/** Lê a saída (já validada pelo schema) do juiz; `undefined` se não houver `winner`. */
export function parseSelection(output: string): SelectionOutput | undefined {
  try {
    const v = JSON.parse(output) as Record<string, unknown>;
    if (typeof v.winner !== "string") return undefined;
    return {
      winner: v.winner.trim(),
      ranking: Array.isArray(v.ranking) ? v.ranking.map(String) : [],
      confidence: String(v.confidence ?? ""),
      decidedBy: String(v.decided_by ?? ""),
    };
  } catch {
    return undefined;
  }
}

export type SelectionDecision = { ok: true; winner: string } | { ok: false; reason: string };

/**
 * Decide com as duas respostas (ordem original e trocada): o mesmo id conhecido nas duas → ele;
 * `NONE` nas duas → nada; qualquer outra combinação → nada, com o motivo.
 */
export function decideSelection(
  first: string,
  second: string,
  ids: readonly string[],
): SelectionDecision {
  if (first !== second) {
    return {
      ok: false,
      reason: `inconsistent: the judge chose ${first} in one order and ${second} in the swapped order`,
    };
  }
  if (first === "NONE") return { ok: false, reason: "winner NONE: no candidate meets the task" };
  if (!ids.includes(first)) return { ok: false, reason: `unknown winner '${first}'` };
  return { ok: true, winner: first };
}
