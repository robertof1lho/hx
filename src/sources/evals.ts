// Leitor puro dos baselines de evals do hx: `<raiz-do-hx>/evals/baselines/baseline-*.json` (ou `docs/evals/` nas versões antigas; ver `resolveHx`).
// Só leitura; o diretório chega por parâmetro. Arquivo malformado é ignorado.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type Summary = Record<string, unknown>;

export interface EvalAttempt {
  case: string;
  attempt: number;
  pass: boolean;
  outcome: string;
  failureClass: string | null;
  oracleExit: number;
  usdEquivalent: number;
  tokens: number;
  tokensCached: number;
  iterations: number;
  /** Chamadas com erro somadas de todas as ferramentas da tentativa. */
  toolErrors: number;
}

export interface Baseline {
  id: string;
  file: string;
  hx: string;
  suite: string;
  repeat: number;
  ts: string;
  summary: Summary;
  attempts: EvalAttempt[];
}

export interface BaselineHead {
  id: string;
  hx: string;
  suite: string;
  repeat: number;
  ts: string;
  summary: Summary;
}

export interface AttemptDetail {
  attempt: number;
  pass: boolean;
  outcome: string;
  failureClass: string | null;
  oracleExit: number;
  usd: number;
  iterations: number;
  tokens: number;
}

export interface CaseDetail {
  case: string;
  tentativas: number;
  passes: number;
  pass1: number;
  custoMedio: number;
  iteracoesMedia: number;
  falhas: Record<string, number>;
  /** Soma de `erro` em `tools` de todas as tentativas do caso. */
  ferramentasComErro: number;
  tentativasDetalhe: AttemptDetail[];
}

export interface BaselineDetail extends BaselineHead {
  casos: CaseDetail[];
}

export interface Metric {
  a: number | null;
  b: number | null;
  /** b − a; null se algum lado faltar. */
  delta: number | null;
}

export interface CompareSide {
  id: string;
  hx: string;
  ts: string;
}

export interface CompareCase {
  case: string;
  /** pass1 de B menor que o de A. */
  piorou: boolean;
  pass1: Metric;
  custoMedio: Metric;
  custoPorResolvido: Metric;
  tokensPorResolvido: Metric;
  cacheHitRate: Metric;
  iteracoesMedia: Metric;
}

export interface Comparison {
  a: CompareSide;
  b: CompareSide;
  resumo: {
    pass1: Metric;
    passK: Metric;
    usdPerResolved: Metric;
    tokensPerResolved: Metric;
    cacheHitRate: Metric;
    iterationsMean: Metric;
  };
  casos: CompareCase[];
}

const FILE_RE = /^baseline-.+\.json$/;

/** Id estável: 12 primeiros hex do sha1 do nome do arquivo (`baseline-xxx.json`). */
export function baselineId(fileName: string): string {
  return createHash("sha1").update(fileName).digest("hex").slice(0, 12);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function parseAttempt(raw: unknown): EvalAttempt | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.case !== "string" || typeof raw.pass !== "boolean") return null;
  let toolErrors = 0;
  if (isRecord(raw.tools)) {
    for (const t of Object.values(raw.tools)) {
      if (isRecord(t)) toolErrors += num(t.erro) ?? 0;
    }
  }
  return {
    case: raw.case,
    attempt: num(raw.attempt) ?? 0,
    pass: raw.pass,
    outcome: typeof raw.outcome === "string" ? raw.outcome : "",
    failureClass: typeof raw.failureClass === "string" ? raw.failureClass : null,
    oracleExit: num(raw.oracleExit) ?? 0,
    usdEquivalent: num(raw.usdEquivalent) ?? 0,
    tokens: num(raw.tokens) ?? 0,
    tokensCached: num(raw.tokensCached) ?? 0,
    iterations: num(raw.iterations) ?? 0,
    toolErrors,
  };
}

function parseBaseline(file: string, text: string): Baseline | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(raw)) return null;
  const { hx, suite, repeat, ts, summary, attempts } = raw;
  if (typeof hx !== "string" || typeof suite !== "string" || typeof ts !== "string") return null;
  if (typeof repeat !== "number" || !isRecord(summary) || !Array.isArray(attempts)) return null;
  const parsed: EvalAttempt[] = [];
  for (const a of attempts as unknown[]) {
    const p = parseAttempt(a);
    if (p !== null) parsed.push(p);
  }
  return { id: baselineId(file), file, hx, suite, repeat, ts, summary, attempts: parsed };
}

function tsMs(ts: string): number {
  const t = Date.parse(ts);
  return Number.isNaN(t) ? 0 : t;
}

/** Todos os baselines válidos de `evalsDir`, mais novo primeiro (por `ts`). Diretório ausente → []. */
export function readBaselines(evalsDir: string): Baseline[] {
  if (!existsSync(evalsDir)) return [];
  let names: string[];
  try {
    names = readdirSync(evalsDir).filter((n) => FILE_RE.test(n));
  } catch {
    return [];
  }
  const out: Baseline[] = [];
  for (const name of names) {
    try {
      const b = parseBaseline(name, readFileSync(join(evalsDir, name), "utf8"));
      if (b !== null) out.push(b);
    } catch {
      // arquivo ilegível: ignorado
    }
  }
  return out.sort((x, y) => tsMs(y.ts) - tsMs(x.ts) || (x.file < y.file ? -1 : x.file > y.file ? 1 : 0));
}

export function toHead(b: Baseline): BaselineHead {
  return { id: b.id, hx: b.hx, suite: b.suite, repeat: b.repeat, ts: b.ts, summary: b.summary };
}

/** Resumo de cada baseline (sem tentativas), mais novo primeiro. */
export function listBaselines(evalsDir: string): BaselineHead[] {
  return readBaselines(evalsDir).map(toHead);
}

export function findBaseline(evalsDir: string, id: string): Baseline | null {
  return readBaselines(evalsDir).find((b) => b.id === id) ?? null;
}

interface CaseAgg {
  name: string;
  attempts: EvalAttempt[];
  passes: number;
  usd: number;
  tokens: number;
  tokensCached: number;
  iterations: number;
}

function groupCases(b: Baseline): CaseAgg[] {
  const map = new Map<string, EvalAttempt[]>();
  for (const a of b.attempts) {
    const list = map.get(a.case);
    if (list === undefined) map.set(a.case, [a]);
    else list.push(a);
  }
  const out: CaseAgg[] = [];
  for (const [name, attempts] of map) {
    attempts.sort((x, y) => x.attempt - y.attempt);
    out.push({
      name,
      attempts,
      passes: attempts.filter((a) => a.pass).length,
      usd: attempts.reduce((s, a) => s + a.usdEquivalent, 0),
      tokens: attempts.reduce((s, a) => s + a.tokens, 0),
      tokensCached: attempts.reduce((s, a) => s + a.tokensCached, 0),
      iterations: attempts.reduce((s, a) => s + a.iterations, 0),
    });
  }
  return out.sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0));
}

/** Detalhe por caso, na ordem de nome. */
export function baselineDetail(b: Baseline): BaselineDetail {
  const casos: CaseDetail[] = groupCases(b).map((c) => {
    const n = c.attempts.length;
    const falhas: Record<string, number> = {};
    for (const a of c.attempts) {
      if (a.failureClass !== null) falhas[a.failureClass] = (falhas[a.failureClass] ?? 0) + 1;
    }
    return {
      case: c.name,
      tentativas: n,
      passes: c.passes,
      pass1: c.passes / n,
      custoMedio: c.usd / n,
      iteracoesMedia: c.iterations / n,
      falhas,
      ferramentasComErro: c.attempts.reduce((s, a) => s + a.toolErrors, 0),
      tentativasDetalhe: c.attempts.map((a) => ({
        attempt: a.attempt,
        pass: a.pass,
        outcome: a.outcome,
        failureClass: a.failureClass,
        oracleExit: a.oracleExit,
        usd: a.usdEquivalent,
        iterations: a.iterations,
        tokens: a.tokens,
      })),
    };
  });
  return { ...toHead(b), casos };
}

function metric(a: number | null, b: number | null): Metric {
  return { a, b, delta: a === null || b === null ? null : b - a };
}

interface CaseValues {
  pass1: number;
  custoMedio: number;
  custoPorResolvido: number | null;
  tokensPorResolvido: number | null;
  cacheHitRate: number | null;
  iteracoesMedia: number;
}

function caseValues(c: CaseAgg): CaseValues {
  const n = c.attempts.length;
  return {
    pass1: c.passes / n,
    custoMedio: c.usd / n,
    custoPorResolvido: c.passes > 0 ? c.usd / c.passes : null,
    tokensPorResolvido: c.passes > 0 ? c.tokens / c.passes : null,
    cacheHitRate: c.tokens > 0 ? c.tokensCached / c.tokens : null,
    iteracoesMedia: c.iterations / n,
  };
}

/** Compara A (referência) com B; delta = B − A. Pioras (pass1 de B < A) primeiro, maior queda primeiro; depois por nome. */
export function compareBaselines(a: Baseline, b: Baseline): Comparison {
  const side = (x: Baseline): CompareSide => ({ id: x.id, hx: x.hx, ts: x.ts });
  const sum = (k: string): Metric => metric(num(a.summary[k]), num(b.summary[k]));
  const ca = new Map(groupCases(a).map((c) => [c.name, caseValues(c)]));
  const cb = new Map(groupCases(b).map((c) => [c.name, caseValues(c)]));
  const names = [...new Set([...ca.keys(), ...cb.keys()])];
  const pick = (k: keyof CaseValues, va: CaseValues | undefined, vb: CaseValues | undefined): Metric =>
    metric(va?.[k] ?? null, vb?.[k] ?? null);
  const casos: CompareCase[] = names.map((name) => {
    const va = ca.get(name);
    const vb = cb.get(name);
    const pass1 = pick("pass1", va, vb);
    return {
      case: name,
      piorou: pass1.delta !== null && pass1.delta < 0,
      pass1,
      custoMedio: pick("custoMedio", va, vb),
      custoPorResolvido: pick("custoPorResolvido", va, vb),
      tokensPorResolvido: pick("tokensPorResolvido", va, vb),
      cacheHitRate: pick("cacheHitRate", va, vb),
      iteracoesMedia: pick("iteracoesMedia", va, vb),
    };
  });
  casos.sort((x, y) => {
    if (x.piorou !== y.piorou) return x.piorou ? -1 : 1;
    if (x.piorou && y.piorou) {
      const d = (x.pass1.delta ?? 0) - (y.pass1.delta ?? 0);
      if (d !== 0) return d;
    }
    return x.case < y.case ? -1 : x.case > y.case ? 1 : 0;
  });
  return {
    a: side(a),
    b: side(b),
    resumo: {
      pass1: sum("pass1"),
      passK: sum("passK"),
      usdPerResolved: sum("usdPerResolved"),
      tokensPerResolved: sum("tokensPerResolved"),
      cacheHitRate: sum("cacheHitRate"),
      iterationsMean: sum("iterationsMean"),
    },
    casos,
  };
}
