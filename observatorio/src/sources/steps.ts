// Etapas de um run, para os cards da aba "etapas" da TUI: uma por fase de workflow (do `phase_done`
// anterior, ou do início, até o `phase_done` dela) ou, num run agêntico, uma por delegação
// (`delegate` → `delegate_done` do mesmo agente). Cada etapa junta o que aconteceu na sua janela —
// agentes, modelos, chamadas, ferramentas, erros, tokens, custo — e o que ela decidiu: os portões
// (`validation.summary`), o veredito e os juízes da revisão, o número do laço de correção e a próxima
// fase. Redutor incremental (uma linha por vez), como o resumo do run: o cache lê o arquivo só uma vez.
//
// Num run agêntico as delegações formam uma árvore (gerente → implementer → reviewer; o reviewer
// pode delegar de novo): cada etapa leva a profundidade e a etapa-mãe, saem em pré-ordem (filhos
// pela hora de início) e irmãos com janelas sobrepostas (os filhos de um `spawn_team`, que abrem
// em `child_start` e fecham em `child_done`) ficam marcados como paralelos.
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
  /** Profundidade da delegação (1 = filho do gerente); 0 numa fase de workflow. */
  depth: number;
  /** `index` da delegação-mãe; null numa fase ou num filho direto do gerente. */
  parent: number | null;
  /**
   * Irmãos (mesma mãe) com janelas sobrepostas rodaram em paralelo: o `index` do primeiro do grupo,
   * igual para todos do grupo. null quando a etapa rodou sozinha (e sempre numa fase).
   */
  parallel: number | null;
}

type Raw = Record<string, unknown>;

interface Window {
  name: string;
  kind: "phase" | "delegate";
  start: string | null;
  /** Ordem de abertura (identifica a delegação; a mãe é apontada por ele). */
  id: number;
  depth: number;
  /** A profundidade veio do evento (`delegate.parentDepth`, `agent_start.depth`) ou é provisória. */
  depthKnown: boolean;
  parentId: number | null;
  /** `child_start.spanId` (filho de `spawn_team`); null numa delegação comum. */
  spanId: string | null;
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
  delegated: Closed[];
  /** A fase em aberto (eventos desde o último `phase_done`). */
  open: Window;
  /** Delegações em aberto, na ordem em que abriram. */
  delegations: Window[];
  /** Próximo `Window.id` de delegação. */
  nextId: number;
  /** Fases já concluídas (para `loopBack`). */
  seen: Set<string>;
  /** Último `phase_done.next`: o nome da fase em aberto. */
  pendingPhase: string | null;
  sawPhase: boolean;
  lastTs: string | null;
  /** Portões que falharam na última validação concluída. */
  lastFailedGates: Set<string>;
}

/** Delegação concluída, com o que monta a árvore. */
interface Closed {
  step: RunStep;
  id: number;
  parentId: number | null;
}

const ERROR_KINDS = new Set(["llm_error", "tool_call_blocked", "workflow_exception"]);
const MAX_ERROR = 160;

function freshWindow(name: string, kind: Window["kind"], start: string | null): Window {
  return {
    name,
    kind,
    start,
    id: 0,
    depth: 0,
    depthKnown: false,
    parentId: null,
    spanId: null,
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
    delegations: [],
    nextId: 1,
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

/** A etapa de uma janela; a profundidade e a árvore são preenchidas por `delegationTree`. */
function toStep(
  st: StepsState,
  w: Window,
  f: { index: number; name: string; status: StepStatus; start: string; end: string | null; next: string | null },
): RunStep {
  return {
    index: f.index,
    name: f.name,
    kind: w.kind,
    status: f.status,
    start: f.start,
    end: f.end,
    durationMs: f.end === null ? null : Math.max(0, Date.parse(f.end) - Date.parse(f.start)),
    next: f.next,
    loopBack: f.next !== null && (st.seen.has(f.next) || f.next === w.name),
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
    depth: w.kind === "delegate" ? w.depth : 0,
    parent: null,
    parallel: null,
  };
}

function close(st: StepsState, w: Window, end: string, ok: boolean, next: string | null): RunStep {
  const into = w.kind === "delegate" ? st.delegated.length : st.steps.length;
  const step = toStep(st, w, {
    index: into + 1,
    name: w.name || "?",
    status: ok ? "ok" : "failed",
    start: w.start ?? end,
    end,
    next,
  });
  if (w.gates.length) st.lastFailedGates = new Set(w.gates.filter((g) => g.status === "failed").map((g) => g.name));
  return step;
}

/**
 * A mãe de uma delegação de profundidade `depth`: a delegação aberta mais recente um nível acima
 * (com irmãos paralelos que delegam, o mais recente é o melhor palpite: o evento não diz quem
 * delegou). Profundidade 1 é filho do gerente, que não é etapa.
 */
function parentFor(st: StepsState, depth: number, self: Window | null): number | null {
  if (depth <= 1) return null;
  for (let i = st.delegations.length - 1; i >= 0; i--) {
    const w = st.delegations[i];
    if (w !== undefined && w !== self && w.depthKnown && w.depth === depth - 1) return w.id;
  }
  return null;
}

function openDelegation(st: StepsState, name: string, ts: string, depth: number | null, spanId: string | null): Window {
  const w = freshWindow(name, "delegate", ts);
  w.id = st.nextId++;
  w.spanId = spanId;
  if (depth !== null) {
    w.depth = depth;
    w.depthKnown = true;
    w.parentId = parentFor(st, depth, null);
  } else w.depth = 1; // provisória: o `agent_start` do filho a corrige
  st.delegations.push(w);
  return w;
}

/** A delegação aberta mais recente do agente (a que recebe os eventos dele). */
function openOf(st: StepsState, agent: string, pred: (w: Window) => boolean = () => true): Window | undefined {
  for (let i = st.delegations.length - 1; i >= 0; i--) {
    const w = st.delegations[i];
    if (w !== undefined && w.name === agent && pred(w)) return w;
  }
  return undefined;
}

function closeDelegation(st: StepsState, w: Window, ts: string, ok: boolean): void {
  st.delegations = st.delegations.filter((d) => d !== w);
  st.delegated.push({ step: close(st, w, ts, ok, null), id: w.id, parentId: w.parentId });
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
  if (kind === "delegate" || kind === "child_start") {
    // `delegate` traz a profundidade da mãe; `child_start` (filho de `spawn_team`) só o span: a
    // profundidade vem da mãe pelo `parentSpanId` ou, sem ele, do `agent_start` do filho.
    const target = str(e.agent);
    if (target === null) return;
    if (kind === "delegate") {
      openDelegation(st, target, ts, typeof e.parentDepth === "number" ? e.parentDepth + 1 : null, null);
      return;
    }
    const mother = st.delegations.find((w) => w.spanId !== null && w.spanId === str(e.parentSpanId));
    const w = openDelegation(st, target, ts, mother?.depthKnown ? mother.depth + 1 : null, str(e.spanId));
    if (mother !== undefined && mother.depthKnown) w.parentId = mother.id;
    return;
  }
  if (kind === "delegate_done" || kind === "child_done") {
    const target = str(e.agent);
    const span = kind === "child_done" ? str(e.spanId) : null;
    const childDepth = typeof e.parentDepth === "number" ? e.parentDepth + 1 : null;
    const w =
      (span !== null ? st.delegations.find((d) => d.spanId === span) : undefined) ??
      (target !== null
        ? (openOf(st, target, (d) => childDepth === null || d.depth === childDepth) ?? openOf(st, target))
        : undefined);
    if (w !== undefined) closeDelegation(st, w, ts, e.ok !== false);
    return;
  }
  if (kind === "phase_done") {
    const phase = str(e.phase) ?? st.pendingPhase ?? "?";
    st.open.name = phase;
    st.open.kind = "phase";
    absorb(st.open, {}, ts);
    const next = str(e.next);
    const nextName = next === "DONE" || next === "FAIL" ? null : next;
    st.steps.push(close(st, st.open, ts, e.ok !== false, next));
    st.seen.add(phase);
    st.sawPhase = true;
    st.pendingPhase = nextName;
    // A próxima fase começa quando esta termina (VALIDATE não "dura 0" por não ter eventos antes).
    st.open = freshWindow(nextName ?? "", "phase", ts);
    return;
  }
  const starting = str(e.agent);
  if (kind === "agent_start" && starting !== null && num(e.depth) >= 1) {
    const depth = num(e.depth);
    const pending = openOf(st, starting, (w) => !w.depthKnown);
    if (pending !== undefined) {
      // A delegação sem profundidade (`delegate` antigo, `child_start` sem mãe conhecida) a recebe aqui.
      pending.depth = depth;
      pending.depthKnown = true;
      pending.parentId = parentFor(st, depth, pending);
    } else if (openOf(st, starting) === undefined) {
      // Filho do gerente sem `delegate` antes (runs antigos não o gravavam) abre a delegação.
      openDelegation(st, starting, ts, depth, null);
    }
  }
  // A fase em aberto conta tudo; a delegação aberta do mesmo agente também (vale num run sem fases).
  absorb(st.open, e, ts);
  const agent = str(e.agent);
  const d = agent !== null ? openOf(st, agent) : undefined;
  if (d !== undefined) absorb(d, e, ts);
}

/**
 * As delegações como árvore, em pré-ordem (filhos pela hora de início): `index` é a posição nela,
 * `parent` o `index` da mãe, e irmãos com janelas sobrepostas ganham o mesmo `parallel`.
 */
function delegationTree(nodes: Closed[]): RunStep[] {
  const ids = new Set(nodes.map((n) => n.id));
  const byStart = (a: Closed, b: Closed) => Date.parse(a.step.start) - Date.parse(b.step.start) || a.id - b.id;
  const children = new Map<number | null, Closed[]>();
  for (const n of nodes) {
    const p = n.parentId !== null && ids.has(n.parentId) ? n.parentId : null;
    children.set(p, [...(children.get(p) ?? []), n]);
  }
  const out: RunStep[] = [];
  const visit = (parent: number | null, parentIndex: number | null, depth: number) => {
    const sibs: RunStep[] = [];
    for (const k of (children.get(parent) ?? []).sort(byStart)) {
      const step: RunStep = { ...k.step, index: out.length + 1, depth, parent: parentIndex, parallel: null };
      out.push(step);
      sibs.push(step);
      visit(k.id, step.index, depth + 1);
    }
    // Grupos de irmãos sobrepostos: varre pela ordem de início guardando o fim mais tarde do grupo.
    let group: RunStep[] = [];
    let groupEnd = Number.NEGATIVE_INFINITY;
    const flush = () => {
      if (group.length > 1) for (const s of group) s.parallel = group[0]?.index ?? null;
      group = [];
    };
    for (const s of sibs) {
      const start = Date.parse(s.start);
      const end = s.end === null ? Number.POSITIVE_INFINITY : Date.parse(s.end);
      if (group.length > 0 && start >= groupEnd) flush();
      groupEnd = group.length === 0 ? end : Math.max(groupEnd, end);
      group.push(s);
    }
    flush();
  };
  visit(null, null, 1);
  return out;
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
  const liveDelegations = (): Closed[] =>
    st.delegations.map((w) => ({
      id: w.id,
      parentId: w.parentId,
      step: toStep(st, w, {
        index: 0,
        name: w.name,
        status: "running",
        start: w.start ?? st.lastTs ?? new Date(0).toISOString(),
        end: null,
        next: null,
      }),
    }));
  if (!phases) return delegationTree([...st.delegated, ...(opts.running ? liveDelegations() : [])]);
  const out = st.steps.map((s) => ({ ...s }));
  if (!opts.running) return out;
  if (!st.sawPhase && !opts.currentPhase) return delegationTree(liveDelegations());
  const phase = st.pendingPhase ?? (st.sawPhase ? null : (opts.currentPhase ?? null));
  if (phase !== null)
    out.push(
      toStep(st, st.open, {
        index: out.length + 1,
        name: phase,
        status: "running",
        start: st.open.start ?? st.lastTs ?? new Date(0).toISOString(),
        end: null,
        next: null,
      }),
    );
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
