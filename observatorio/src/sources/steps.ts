// Etapas de um run, para os cards da aba "etapas" da TUI: uma por fase de workflow (do `phase_done`
// anterior, ou do início, até o `phase_done` dela) ou, num run agêntico, uma por delegação
// (`delegate` → `delegate_done` do mesmo agente). Cada etapa junta o que aconteceu na sua janela —
// agentes, modelos, chamadas, ferramentas, erros, tokens, custo — e o que ela decidiu: os portões
// (`validation.summary`), o veredito e os juízes da revisão, o número do laço de correção e a próxima
// fase. Redutor incremental (uma linha por vez), como o resumo do run: o cache lê o arquivo só uma vez.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { toIso } from "./runs.ts";

export type StepStatus = "ok" | "failed" | "running";
export type GateStatus = "ok" | "failed" | "skip";

export interface StepGate {
  name: string;
  status: GateStatus;
}

export interface StepReview {
  approved: boolean;
  /** Juízes do painel (hx ADR-0043) com o voto de cada um; vazio sem painel. */
  judges: { name: string; ok: boolean }[];
  /** Critérios do ledger da revisão; null sem ledger. */
  criteria: { total: number; failing: number } | null;
}

export interface RunStep {
  /** 1, 2, 3… na ordem em que aconteceram. */
  index: number;
  /** A fase (IMPLEMENT, VALIDATE…) ou o agente delegado. */
  name: string;
  kind: "phase" | "delegate";
  status: StepStatus;
  start: string;
  /** null = em andamento. */
  end: string | null;
  durationMs: number | null;
  /** Próxima fase (`phase_done.next`); null fora de workflow ou no fim. */
  next: string | null;
  /** `next` é uma fase que já rodou antes (o laço volta: VALIDATE ↻). */
  loopBack: boolean;
  agents: string[];
  models: string[];
  llmCalls: number;
  toolCalls: number;
  /** Ferramenta com `ERROR:`/`BLOCKED:`, chamada bloqueada, erro do modelo. */
  errors: number;
  firstError: string | null;
  inTokens: number;
  outTokens: number;
  usd: number;
  gates: StepGate[];
  /** `validation.passed` da etapa; null sem validação nela. */
  validationPassed: boolean | null;
  /** A primeira falha da validação (`validation.firstFailure`, hx ≥ 2026-10-20): portão e trecho. */
  failure: { gate: string; excerpt: string } | null;
  /** Portões que falharam na validação anterior e passaram nesta (o que o laço consertou). */
  fixedGates: string[];
  review: StepReview | null;
  /** `correction_loop.n` emitido na etapa; null sem laço. */
  correction: number | null;
}

type Raw = Record<string, unknown>;

interface Window {
  name: string;
  kind: "phase" | "delegate";
  start: string | null;
  agents: Set<string>;
  models: Set<string>;
  llmCalls: number;
  toolCalls: number;
  errors: number;
  firstError: string | null;
  inTokens: number;
  outTokens: number;
  usd: number;
  gates: StepGate[];
  validationPassed: boolean | null;
  failure: { gate: string; excerpt: string } | null;
  review: StepReview | null;
  correction: number | null;
}

export interface StepsState {
  /** Fases concluídas. */
  steps: RunStep[];
  /** Delegações concluídas: viram as etapas só num run sem fases (o agêntico). */
  delegated: RunStep[];
  /** A fase em aberto (eventos desde o último `phase_done`). */
  open: Window;
  /** Delegações em aberto, por agente delegado. */
  delegations: Map<string, Window>;
  /** Fases já concluídas (para `loopBack`). */
  seen: Set<string>;
  /** Último `phase_done.next`: o nome da fase em aberto. */
  pendingPhase: string | null;
  sawPhase: boolean;
  lastTs: string | null;
  /** Portões que falharam na última validação concluída. */
  lastFailedGates: Set<string>;
}

const ERROR_KINDS = new Set(["llm_error", "tool_call_blocked", "workflow_exception"]);
const MAX_ERROR = 160;

function freshWindow(name: string, kind: Window["kind"], start: string | null): Window {
  return {
    name,
    kind,
    start,
    agents: new Set(),
    models: new Set(),
    llmCalls: 0,
    toolCalls: 0,
    errors: 0,
    firstError: null,
    inTokens: 0,
    outTokens: 0,
    usd: 0,
    gates: [],
    validationPassed: null,
    failure: null,
    review: null,
    correction: null,
  };
}

export function freshStepsState(): StepsState {
  return {
    steps: [],
    delegated: [],
    open: freshWindow("", "phase", null),
    delegations: new Map(),
    seen: new Set(),
    pendingPhase: null,
    sawPhase: false,
    lastTs: null,
    lastFailedGates: new Set(),
  };
}

const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
/** O trecho da falha: até 3 linhas, cada uma cortada, sem linhas vazias. */
const clipLines = (s: string): string =>
  s
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 3)
    .map((l) => (l.length > MAX_ERROR ? `${l.slice(0, MAX_ERROR - 1)}…` : l))
    .join("\n");

/** Portões ok nesta validação que tinham falhado na anterior. */
function fixedOf(st: StepsState, w: Window): string[] {
  return w.gates.filter((g) => g.status === "ok" && st.lastFailedGates.has(g.name)).map((g) => g.name);
}

const clip = (s: string): string => {
  const flat = s.replace(/\s+/g, " ").trim();
  return flat.length > MAX_ERROR ? `${flat.slice(0, MAX_ERROR - 1)}…` : flat;
};

/** `tipos=ok | lint=FALHOU | wiki=skip` (o `summary()` do relatório de portões do hx). */
export function parseGates(summary: unknown): StepGate[] {
  if (typeof summary !== "string") return [];
  const out: StepGate[] = [];
  for (const part of summary.split(" | ")) {
    const m = /^([A-Za-z0-9_.:-]+)=(ok|FALHOU|skip)$/.exec(part.trim());
    if (m?.[1] !== undefined)
      out.push({ name: m[1], status: m[2] === "FALHOU" ? "failed" : m[2] === "skip" ? "skip" : "ok" });
  }
  return out;
}

function absorb(w: Window, e: Raw, ts: string): void {
  if (w.start === null) w.start = ts;
  const kind = str(e.kind) ?? "";
  const agent = str(e.agent);
  if (agent !== null && kind !== "delegate" && kind !== "delegate_done") w.agents.add(agent);
  if (kind === "llm_call") {
    w.llmCalls++;
    const model = str(e.model);
    if (model !== null) w.models.add(model);
    w.inTokens += num(e.inTokens);
    w.outTokens += num(e.outTokens);
    w.usd += num(e.usd);
  } else if (kind === "tool_call") {
    w.toolCalls++;
    const result = typeof e.result === "string" ? e.result : "";
    if (result.startsWith("ERROR:") || result.startsWith("BLOCKED:")) {
      w.errors++;
      w.firstError ??= clip(`${str(e.tool) ?? "?"}: ${result}`);
    }
  } else if (ERROR_KINDS.has(kind)) {
    w.errors++;
    w.firstError ??= clip(`${kind}: ${str(e.message) ?? str(e.reason) ?? str(e.tool) ?? ""}`);
  } else if (kind === "validation") {
    w.gates = parseGates(e.summary);
    w.validationPassed = typeof e.passed === "boolean" ? e.passed : null;
    const f = e.firstFailure;
    w.failure =
      typeof f === "object" && f !== null && typeof (f as Raw).gate === "string" && typeof (f as Raw).excerpt === "string"
        ? { gate: (f as Raw).gate as string, excerpt: clipLines((f as Raw).excerpt as string) }
        : null;
  } else if (kind === "review") {
    w.review = { judges: [], criteria: null, ...w.review, approved: e.approved === true };
  } else if (kind === "review_panel") {
    const judges = Array.isArray(e.judges) ? e.judges.map(String) : [];
    const verdicts = Array.isArray(e.verdicts) ? e.verdicts.map(String) : [];
    w.review = {
      approved: e.approved === true,
      criteria: w.review?.criteria ?? null,
      judges: judges.map((name, i) => ({ name, ok: verdicts[i] === "approved" })),
    };
  } else if (kind === "review_ledger") {
    const total = num(e.total);
    const failing = Array.isArray(e.failing) ? e.failing.length : 0;
    w.review = {
      approved: w.review?.approved ?? failing === 0,
      judges: w.review?.judges ?? [],
      criteria: { total, failing },
    };
  } else if (kind === "correction_loop") {
    w.correction = num(e.n) || null;
  }
}

function close(
  st: StepsState,
  into: RunStep[],
  w: Window,
  end: string,
  ok: boolean,
  next: string | null,
): void {
  const start = w.start ?? end;
  into.push({
    index: into.length + 1,
    name: w.name || "?",
    kind: w.kind,
    status: ok ? "ok" : "failed",
    start,
    end,
    durationMs: Math.max(0, Date.parse(end) - Date.parse(start)),
    next,
    loopBack: next !== null && (st.seen.has(next) || next === w.name),
    agents: [...w.agents],
    models: [...w.models],
    llmCalls: w.llmCalls,
    toolCalls: w.toolCalls,
    errors: w.errors,
    firstError: w.firstError,
    inTokens: w.inTokens,
    outTokens: w.outTokens,
    usd: w.usd,
    gates: w.gates,
    validationPassed: w.validationPassed,
    failure: w.failure,
    fixedGates: fixedOf(st, w),
    review: w.review,
    correction: w.correction,
  });
  if (w.gates.length) st.lastFailedGates = new Set(w.gates.filter((g) => g.status === "failed").map((g) => g.name));
}

/** Uma linha do events.jsonl. Linha vazia, quebrada ou sem `ts` válido não conta. */
export function applyStepLine(st: StepsState, line: string): void {
  const t = line.trim();
  if (!t) return;
  let e: Raw;
  try {
    const v: unknown = JSON.parse(t);
    if (typeof v !== "object" || v === null || Array.isArray(v)) return;
    e = v as Raw;
  } catch {
    return;
  }
  const ts = toIso(e.ts);
  if (ts === null) return;
  st.lastTs = ts;
  const kind = str(e.kind) ?? "";
  if (kind === "delegate") {
    const target = str(e.agent);
    if (target !== null) st.delegations.set(target, freshWindow(target, "delegate", ts));
    return;
  }
  if (kind === "delegate_done") {
    const target = str(e.agent);
    const w = target !== null ? st.delegations.get(target) : undefined;
    if (target !== null && w !== undefined) {
      st.delegations.delete(target);
      close(st, st.delegated, w, ts, e.ok !== false, null);
    }
    return;
  }
  if (kind === "phase_done") {
    const phase = str(e.phase) ?? st.pendingPhase ?? "?";
    st.open.name = phase;
    st.open.kind = "phase";
    absorb(st.open, {}, ts);
    const next = str(e.next);
    const nextName = next === "DONE" || next === "FAIL" ? null : next;
    close(st, st.steps, st.open, ts, e.ok !== false, next);
    st.seen.add(phase);
    st.sawPhase = true;
    st.pendingPhase = nextName;
    // A próxima fase começa quando esta termina (VALIDATE não "dura 0" por não ter eventos antes).
    st.open = freshWindow(nextName ?? "", "phase", ts);
    return;
  }
  // Filho do gerente (`agent_start` com depth ≥ 1) abre a delegação quando não houve `delegate`
  // (runs antigos não o gravavam).
  const starting = str(e.agent);
  if (kind === "agent_start" && starting !== null && num(e.depth) >= 1 && !st.delegations.has(starting))
    st.delegations.set(starting, freshWindow(starting, "delegate", ts));
  // A fase em aberto conta tudo; a delegação aberta do mesmo agente também (vale num run sem fases).
  absorb(st.open, e, ts);
  const agent = str(e.agent);
  const d = agent !== null ? st.delegations.get(agent) : undefined;
  if (d !== undefined) absorb(d, e, ts);
}

/**
 * As etapas do run: as concluídas e, com o run em andamento, a etapa aberta (`status: running`) —
 * a fase atual (`next` do último `phase_done`, senão `currentPhase`, a do state.json) e as
 * delegações sem `delegate_done`. Run de workflow sem nenhuma fase e sem delegação: nenhuma etapa.
 */
export function finishSteps(
  st: StepsState,
  opts: { running: boolean; currentPhase?: string | null },
): RunStep[] {
  // Com fases, as fases; sem nenhuma, as delegações (run agêntico).
  const phases = st.sawPhase || st.delegated.length === 0;
  const out = (phases ? st.steps : st.delegated).map((s) => ({ ...s }));
  if (!opts.running) return out;
  const live = (w: Window, name: string): RunStep => {
    const start = w.start ?? st.lastTs ?? new Date(0).toISOString();
    return {
      index: out.length + 1,
      name,
      kind: w.kind,
      status: "running",
      start,
      end: null,
      durationMs: null,
      next: null,
      loopBack: false,
      agents: [...w.agents],
      models: [...w.models],
      llmCalls: w.llmCalls,
      toolCalls: w.toolCalls,
      errors: w.errors,
      firstError: w.firstError,
      inTokens: w.inTokens,
      outTokens: w.outTokens,
      usd: w.usd,
      gates: w.gates,
      validationPassed: w.validationPassed,
      failure: w.failure,
      fixedGates: fixedOf(st, w),
      review: w.review,
      correction: w.correction,
    };
  };
  if (!phases || (!st.sawPhase && !opts.currentPhase)) {
    for (const w of st.delegations.values()) out.push(live(w, w.name));
    return out;
  }
  const phase = st.pendingPhase ?? (st.sawPhase ? null : (opts.currentPhase ?? null));
  if (phase !== null) out.push(live(st.open, phase));
  return out;
}

/** Lê o events.jsonl inteiro (sem cache; o servidor usa `createRunCache`). */
export function readSteps(
  runDir: string,
  opts: { running: boolean; currentPhase?: string | null } = { running: false },
): RunStep[] {
  const path = join(runDir, "events.jsonl");
  if (!existsSync(path)) return [];
  const st = freshStepsState();
  for (const line of readFileSync(path, "utf8").split("\n")) applyStepLine(st, line);
  return finishSteps(st, opts);
}
