// SPEC-0013 Q11.5 e §8.5: comparação A×B com intervalo bootstrap.
// Regressão = pass@1 cai > 1 tarefa ou USD sobe > 25%. Diferença cujo intervalo
// contém 0 = "dentro do ruído" (não prova ganho nem perda).
import { isExcluded } from "./summary.ts";
import type { Attempt } from "./types.ts";

export interface CompareOpts {
  iterations?: number;
  seed?: number;
}

export interface Comparison {
  cases: string[];
  solvedA: number;
  solvedB: number;
  deltaSolved: number;
  usdA: number;
  usdB: number;
  deltaUsdPct: number;
  solvedCi: [number, number];
  usdPctCi: [number, number];
  noise: { solved: boolean; usd: boolean };
  regression: boolean;
  reasons: string[];
  verdict: "regressão" | "dentro do ruído" | "diferença fora do ruído";
}

/** PRNG determinístico (mulberry32): o mesmo seed dá o mesmo intervalo. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type ByCase = Map<string, Attempt[]>;

function group(xs: Attempt[]): ByCase {
  const m: ByCase = new Map();
  for (const a of xs) {
    if (isExcluded(a)) continue;
    const l = m.get(a.case) ?? [];
    l.push(a);
    m.set(a.case, l);
  }
  return m;
}

/** Tarefas resolvidas esperadas (soma do pass@1 por caso) e USD médio por tentativa. */
function stats(g: ByCase, cases: string[]): { solved: number; usd: number } {
  let solved = 0;
  let usd = 0;
  let n = 0;
  for (const c of cases) {
    const l = g.get(c) ?? [];
    if (!l.length) continue;
    solved += l.filter((a) => a.pass).length / l.length;
    for (const a of l) usd += a.usdEquivalent;
    n += l.length;
  }
  return { solved, usd: n ? usd / n : 0 };
}

/** Reamostra as tentativas dentro de cada caso (bootstrap estratificado). */
function resample(g: ByCase, cases: string[], r: () => number): ByCase {
  const m: ByCase = new Map();
  for (const c of cases) {
    const l = g.get(c) ?? [];
    m.set(
      c,
      l.map(() => l[Math.floor(r() * l.length)] as Attempt),
    );
  }
  return m;
}

function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.floor(q * (sorted.length - 1))));
  return sorted[i] ?? 0;
}

const pctOf = (b: number, a: number): number => (a > 0 ? (b - a) / a : b > 0 ? 1 : 0);

export function compareRuns(a: Attempt[], b: Attempt[], opts: CompareOpts = {}): Comparison {
  const iterations = opts.iterations ?? 2000;
  const r = rng(opts.seed ?? 1);
  const ga = group(a);
  const gb = group(b);
  const cases = [...ga.keys()].filter((c) => gb.has(c)).sort();
  const sa = stats(ga, cases);
  const sb = stats(gb, cases);
  const deltaSolved = sb.solved - sa.solved;
  const deltaUsdPct = pctOf(sb.usd, sa.usd);

  const ds: number[] = [];
  const du: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const xa = stats(resample(ga, cases, r), cases);
    const xb = stats(resample(gb, cases, r), cases);
    ds.push(xb.solved - xa.solved);
    du.push(pctOf(xb.usd, xa.usd));
  }
  ds.sort((x, y) => x - y);
  du.sort((x, y) => x - y);
  const solvedCi: [number, number] = [quantile(ds, 0.025), quantile(ds, 0.975)];
  const usdPctCi: [number, number] = [quantile(du, 0.025), quantile(du, 0.975)];
  const noise = {
    solved: solvedCi[0] <= 0 && solvedCi[1] >= 0,
    usd: usdPctCi[0] <= 0 && usdPctCi[1] >= 0,
  };

  const reasons: string[] = [];
  if (deltaSolved < -1 - 1e-9) {
    reasons.push(`pass@1 caiu ${(-deltaSolved).toFixed(2)} tarefas (> 1)`);
  }
  if (deltaUsdPct > 0.25 + 1e-9) {
    reasons.push(`USD subiu ${(deltaUsdPct * 100).toFixed(1)}% (> 25%)`);
  }
  const regression = reasons.length > 0;
  return {
    cases,
    solvedA: sa.solved,
    solvedB: sb.solved,
    deltaSolved,
    usdA: sa.usd,
    usdB: sb.usd,
    deltaUsdPct,
    solvedCi,
    usdPctCi,
    noise,
    regression,
    reasons,
    verdict: regression
      ? "regressão"
      : noise.solved && noise.usd
        ? "dentro do ruído"
        : "diferença fora do ruído",
  };
}

export function formatComparison(c: Comparison): string {
  const f = (x: number) => x.toFixed(2);
  return [
    `casos comparados: ${c.cases.length}`,
    `tarefas resolvidas: A ${f(c.solvedA)} → B ${f(c.solvedB)} (Δ ${f(c.deltaSolved)}; IC95 [${f(c.solvedCi[0])}, ${f(c.solvedCi[1])}]${c.noise.solved ? ", dentro do ruído" : ""})`,
    `USD por tentativa: A ${c.usdA.toFixed(4)} → B ${c.usdB.toFixed(4)} (Δ ${(c.deltaUsdPct * 100).toFixed(1)}%; IC95 [${(c.usdPctCi[0] * 100).toFixed(1)}%, ${(c.usdPctCi[1] * 100).toFixed(1)}%]${c.noise.usd ? ", dentro do ruído" : ""})`,
    `veredito: ${c.verdict}${c.reasons.length ? ` — ${c.reasons.join("; ")}` : ""}`,
  ].join("\n");
}
