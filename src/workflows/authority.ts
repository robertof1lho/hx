// decisão: ADR-0024
// Emenda 2026-10-13 (runs finance-plan 02bffc e 0cf6b3): o laço de correção do `implement`
// lembra o que foi BLOCKED em cada rodada (IMPLEMENT/CORRECT), mostra a lista no handoff do
// próximo CORRECT e para com `halted_needs_authority` quando a rodada não pode progredir sem
// autoridade — em vez de repetir as mesmas edições bloqueadas até `halted_max_corrections`.
// Também acha, na partida, os caminhos protegidos que a tarefa cita (`task_needs_authority`).
import type { EventLog } from "../kernel/events.ts";
import { protectedPattern } from "../permissions/paths.ts";
import type { RunState } from "./types.ts";

/** Desfecho: a correção depende de um caminho/comando que só um agente com autoridade faz. */
export const HALTED_NEEDS_AUTHORITY = "halted_needs_authority";

/** Uma chamada bloqueada, já reduzida ao que importa entre rodadas. */
export interface BlockedHit {
  tool: string;
  /** Caminho ou comando; `""` quando o evento não o trouxe. */
  target: string;
  /** Motivo curto (1ª frase, sem o prefixo `BLOCKED:`). */
  reason: string;
}

/** Bloqueio acumulado no estado do run (vai ao `state.json`; `hx resume` o mantém). */
interface BlockedAttempt extends BlockedHit {
  /** Rodada (IMPLEMENT = 1, cada CORRECT +1) em que apareceu pela primeira vez. */
  firstRound: number;
}

/** A última rodada de CORRECT: o que bloqueou nela e se o diff mudou (`null` = desconhecido). */
interface LastCorrect {
  round: number;
  changed: boolean | null;
  blocked: string[];
}

export interface NeedsAuthority {
  targets: string[];
  /** `unchanged`: a rodada não mudou nada; `repeated`: repetiu bloqueios de rodadas anteriores. */
  why: "unchanged" | "repeated";
  /** Texto para o report e para o operador (pt-BR). */
  reason: string;
}

const REASON_MAX = 160;
const SECTION_MAX_ITEMS = 20;

/** Motivo curto: sem `BLOCKED:`, até o fim da 1ª frase, com teto. */
export function shortReason(reason: string): string {
  const text = reason.replace(/^\s*BLOCKED:\s*/, "").trim();
  const end = text.search(/\.(\s|$)/);
  const first = end >= 0 ? text.slice(0, end) : text;
  return first.length <= REASON_MAX ? first : `${first.slice(0, REASON_MAX - 1)}…`;
}

const key = (h: BlockedHit): string => `${h.tool}\u0000${h.target}\u0000${h.reason}`;

function hitOf(rec: Record<string, unknown>): BlockedHit {
  const reason = typeof rec.reason === "string" ? rec.reason : "";
  // Evento sem `target` (anterior à emenda): o caminho entre aspas do motivo do modo auto.
  const quoted = /'([^']+)'/.exec(reason)?.[1] ?? "";
  const target = typeof rec.target === "string" && rec.target !== "" ? rec.target : quoted;
  return { tool: String(rec.tool ?? ""), target, reason: shortReason(reason) };
}

/**
 * Roda `run` (uma fase de agente) coletando os `tool_call_blocked` de todos os agentes do run
 * nesse intervalo — o `main` e quem ele delegar —, sem repetir (ferramenta, alvo, motivo).
 */
export async function collectBlocked<T>(
  log: Pick<EventLog, "subscribe">,
  run: () => Promise<T>,
): Promise<{ result: T; blocked: BlockedHit[] }> {
  const blocked: BlockedHit[] = [];
  const seen = new Set<string>();
  const stop = log.subscribe((rec) => {
    if (rec.kind !== "tool_call_blocked") return;
    const h = hitOf(rec);
    if (seen.has(key(h))) return;
    seen.add(key(h));
    blocked.push(h);
  });
  try {
    return { result: await run(), blocked };
  } finally {
    stop();
  }
}

function attempts(state: RunState): BlockedAttempt[] {
  const v = state.data.blockedAttempts;
  return Array.isArray(v) ? (v as BlockedAttempt[]) : [];
}

/**
 * Fecha uma rodada (IMPLEMENT ou CORRECT): acumula os bloqueios e, num CORRECT, guarda o que
 * o CORRECT_CHECK seguinte precisa para decidir se para (`authorityStop`).
 */
export function recordRound(
  state: RunState,
  phase: "IMPLEMENT" | "CORRECT",
  blocked: BlockedHit[],
  changed: boolean | null,
): void {
  const round = (typeof state.data.blockRound === "number" ? state.data.blockRound : 0) + 1;
  state.data.blockRound = round;
  const all = attempts(state);
  const known = new Set(all.map(key));
  for (const h of blocked) if (!known.has(key(h))) all.push({ ...h, firstRound: round });
  state.data.blockedAttempts = all;
  if (phase === "CORRECT") {
    const last: LastCorrect = { round, changed, blocked: blocked.map(key) };
    state.data.lastCorrect = last;
  }
}

/** Seção do handoff do CORRECT (texto para o modelo); `""` sem bloqueio no run. */
export function blockedSection(state: RunState): string {
  const all = attempts(state);
  if (all.length === 0) return "";
  const shown = all.slice(0, SECTION_MAX_ITEMS);
  const lines = shown.map((a) => `- ${[a.tool, a.target].filter(Boolean).join(" ")}: ${a.reason}`);
  if (all.length > shown.length) lines.push(`- … ${all.length - shown.length} more`);
  return [
    "## Already tried and blocked",
    "Earlier rounds of this run made these calls and the permission policy BLOCKED them; this run has no authority to make them. Do not repeat them. If a reviewer point can only be met through one of them, say so in your report (which point, which blocked call) and move on with the rest.",
    ...lines,
  ].join("\n");
}

/**
 * Regra de parada (emenda ADR-0024). Antes de outra rodada, para quando o último CORRECT
 * esbarrou em algum bloqueio E (a) não mudou o diff, ou (b) todos os seus bloqueios já tinham
 * aparecido numa rodada anterior — o agente insistiu apesar da lista no handoff, então o ponto
 * que continua falhando depende deles. Sem bloqueio no último CORRECT, o laço segue o normal.
 */
export function authorityStop(state: RunState): NeedsAuthority | null {
  const last = state.data.lastCorrect as LastCorrect | undefined;
  if (!last || !Array.isArray(last.blocked) || last.blocked.length === 0) return null;
  const inRound = new Set(last.blocked);
  const hits = attempts(state).filter((a) => inRound.has(key(a)));
  if (hits.length === 0) return null;
  const unchanged = last.changed === false;
  const repeated = hits.every((a) => a.firstRound < last.round);
  if (!unchanged && !repeated) return null;
  const targets = [...new Set(hits.map((a) => a.target || a.tool))];
  const why = unchanged ? "unchanged" : "repeated";
  const cause = unchanged
    ? "a última rodada de correção não mudou nada"
    : "a última rodada de correção repetiu chamadas já bloqueadas";
  return {
    targets,
    why,
    reason: `${cause}: precisa de um agente com autoridade (gerente) ou do operador para ${targets.join(", ")}`,
  };
}

/** Tokens da tarefa que parecem caminho: sem pontuação em volta, sem `./` na frente. */
function pathTokens(text: string): string[] {
  return text
    .split(/[\s`'"()<>[\]{},;]+/)
    .map((t) => t.replace(/^\.\//, "").replace(/[.:;!?]+$/, ""))
    .filter((t) => t.length > 1 && !t.includes("://"));
}

/**
 * Caminhos protegidos (ADR-0024, `PROTECTED_GLOBS`) que a tarefa cita, na ordem, sem repetir.
 * Heurística de aviso: citar já conta (não tenta ler se o verbo é "mude" ou "leia"); um
 * diretório citado (`docs/adr/`) conta pelo que há dentro dele.
 */
export function taskProtectedPaths(task: string): string[] {
  const out: string[] = [];
  for (const t of pathTokens(task)) {
    const hit = protectedPattern(t) ?? (t.endsWith("/") ? protectedPattern(`${t}x`) : null);
    if (hit && !out.includes(t)) out.push(t);
  }
  return out;
}
