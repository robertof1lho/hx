// SPEC-0013 Q11.5 e §8.5: comparação A×B com intervalo bootstrap.
// Regressão = pass@1 cai > 1 tarefa ou custo sobe > 25%. Diferença cujo intervalo
// contém 0 = "dentro do ruído" (não prova ganho nem perda).
// Custo = USD equivalente; no proxy por assinatura ele é 0 e não discrimina, então a
// métrica de custo passa a ser tokens totais (E1.6). Tokens e wall_s por caso saem no relatório.
import { type CostMetric, isExcluded } from "./summary.ts";
import type { Attempt } from "./types.ts";

export interface CompareOpts {
  iterations?: number;
  seed?: number;
}

export interface CaseComparison {
  case: string;
  solvedA: number;
  solvedB: number;
  tokensA: number;
  tokensB: number;
  wallA: number;
  wallB: number;
}

export interface Comparison {
  cases: string[];
  solvedA: number;
  solvedB: number;
  deltaSolved: number;
  usdA: number;
  usdB: number;
  deltaUsdPct: number;
  /** Métrica que decide regressão de custo: USD só se os dois braços cobram; senão tokens. */
  costMetric: CostMetric;
  costA: number;
  costB: number;
  deltaCostPct: number;
  /** Tokens totais e wall_s médios por tentativa válida. */
  tokensA: number;
  tokensB: number;
  wallA: number;
  wallB: number;
  perCase: CaseComparison[];
  solvedCi: [number, number];
  usdPctCi: [number, number];
  costPctCi: [number, number];
  noise: { solved: boolean; usd: boolean; cost: boolean };
  regression: boolean;
  reasons: string[];
  verdict: "regressão" | "dentro do ruído" | "melhora" | "diferença fora do ruído";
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

interface Stats {
  solved: number;
  usd: number;
  tokens: number;
  wall: number;
}

/** Tarefas resolvidas esperadas (soma do pass@1 por caso) e médias por tentativa. */
function stats(g: ByCase, cases: string[]): Stats {
  let solved = 0;
  let usd = 0;
  let tokens = 0;
  let wall = 0;
  let n = 0;
  for (const c of cases) {
    const l = g.get(c) ?? [];
    if (!l.length) continue;
    solved += l.filter((a) => a.pass).length / l.length;
    for (const a of l) {
      usd += a.usdEquivalent;
      tokens += a.tokens;
      wall += a.wall_s;
    }
    n += l.length;
  }
  return { solved, usd: n ? usd / n : 0, tokens: n ? tokens / n : 0, wall: n ? wall / n : 0 };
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

function interval(xs: number[]): [number, number] {
  const sorted = [...xs].sort((x, y) => x - y);
  return [quantile(sorted, 0.025), quantile(sorted, 0.975)];
}

const containsZero = (c: [number, number]): boolean => c[0] <= 0 && c[1] >= 0;

function perCaseOf(ga: ByCase, gb: ByCase, cases: string[]): CaseComparison[] {
  return cases.map((c) => {
    const a = stats(ga, [c]);
    const b = stats(gb, [c]);
    return {
      case: c,
      solvedA: a.solved,
      solvedB: b.solved,
      tokensA: a.tokens,
      tokensB: b.tokens,
      wallA: a.wall,
      wallB: b.wall,
    };
  });
}

export function compareRuns(a: Attempt[], b: Attempt[], opts: CompareOpts = {}): Comparison {
  const iterations = opts.iterations ?? 2000;
  const r = rng(opts.seed ?? 1);
  const ga = group(a);
  const gb = group(b);
  const cases = [...ga.keys()].filter((c) => gb.has(c)).sort();
  const sa = stats(ga, cases);
  const sb = stats(gb, cases);
  // USD só discrimina se os dois braços cobram; no proxy por assinatura ele é 0 → tokens.
  const costMetric: CostMetric = sa.usd > 0 && sb.usd > 0 ? "usd" : "tokens";
  const cost = (x: Stats): number => (costMetric === "usd" ? x.usd : x.tokens);
  const deltaSolved = sb.solved - sa.solved;
  const deltaUsdPct = pctOf(sb.usd, sa.usd);
  const deltaCostPct = pctOf(cost(sb), cost(sa));

  const ds: number[] = [];
  const du: number[] = [];
  const dc: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const xa = stats(resample(ga, cases, r), cases);
    const xb = stats(resample(gb, cases, r), cases);
    ds.push(xb.solved - xa.solved);
    du.push(pctOf(xb.usd, xa.usd));
    dc.push(pctOf(cost(xb), cost(xa)));
  }
  const solvedCi = interval(ds);
  const usdPctCi = interval(du);
  const costPctCi = interval(dc);
  const noise = {
    solved: containsZero(solvedCi),
    usd: containsZero(usdPctCi),
    cost: containsZero(costPctCi),
  };

  const reasons: string[] = [];
  if (deltaSolved < -1 - 1e-9) {
    reasons.push(`pass@1 caiu ${(-deltaSolved).toFixed(2)} tarefas (> 1)`);
  }
  if (deltaCostPct > 0.25 + 1e-9) {
    reasons.push(
      `${costMetric === "usd" ? "USD" : "tokens"} subiu ${(deltaCostPct * 100).toFixed(1)}% (> 25%)`,
    );
  }
  const regression = reasons.length > 0;
  // melhora: algum eixo melhora fora do ruído e nenhum piora fora do ruído.
  const better = solvedCi[0] > 0 || costPctCi[1] < 0;
  const worse = solvedCi[1] < 0 || costPctCi[0] > 0;
  return {
    cases,
    solvedA: sa.solved,
    solvedB: sb.solved,
    deltaSolved,
    usdA: sa.usd,
    usdB: sb.usd,
    deltaUsdPct,
    costMetric,
    costA: cost(sa),
    costB: cost(sb),
    deltaCostPct,
    tokensA: sa.tokens,
    tokensB: sb.tokens,
    wallA: sa.wall,
    wallB: sb.wall,
    perCase: perCaseOf(ga, gb, cases),
    solvedCi,
    usdPctCi,
    costPctCi,
    noise,
    regression,
    reasons,
    verdict: regression
      ? "regressão"
      : noise.solved && noise.cost
        ? "dentro do ruído"
        : better && !worse
          ? "melhora"
          : "diferença fora do ruído",
  };
}

export function formatComparison(c: Comparison): string {
  const f = (x: number) => x.toFixed(2);
  const p = (x: number) => `${(x * 100).toFixed(1)}%`;
  const costLine =
    c.costMetric === "usd"
      ? `USD por tentativa: A ${c.costA.toFixed(4)} → B ${c.costB.toFixed(4)}`
      : `tokens por tentativa (USD equivalente é 0): A ${Math.round(c.costA)} → B ${Math.round(c.costB)}`;
  const lines = [
    `casos comparados: ${c.cases.length}`,
    `tarefas resolvidas: A ${f(c.solvedA)} → B ${f(c.solvedB)} (Δ ${f(c.deltaSolved)}; IC95 [${f(c.solvedCi[0])}, ${f(c.solvedCi[1])}]${c.noise.solved ? ", dentro do ruído" : ""})`,
    `${costLine} (Δ ${p(c.deltaCostPct)}; IC95 [${p(c.costPctCi[0])}, ${p(c.costPctCi[1])}]${c.noise.cost ? ", dentro do ruído" : ""})`,
    `wall_s por tentativa: A ${c.wallA.toFixed(1)} → B ${c.wallB.toFixed(1)}; tokens por tentativa: A ${Math.round(c.tokensA)} → B ${Math.round(c.tokensB)}`,
  ];
  for (const k of c.perCase) {
    lines.push(
      `  ${k.case}: resolvida A ${f(k.solvedA)} → B ${f(k.solvedB)}; tokens ${Math.round(k.tokensA)} → ${Math.round(k.tokensB)}; wall_s ${k.wallA.toFixed(1)} → ${k.wallB.toFixed(1)}`,
    );
  }
  lines.push(`veredito: ${c.verdict}${c.reasons.length ? ` — ${c.reasons.join("; ")}` : ""}`);
  return lines.join("\n");
}
