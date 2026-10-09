// Agregados puros por janela e séries por minuto. Só rotas de geração entram em p50/p95/máx.
import type { Account, GinEntry, LatencyStats, ModelStats, UpstreamFailure, UsageRecord, WindowStats } from "./types.ts";

export const GENERATION_ROUTES: ReadonlySet<string> = new Set(["/v1/messages", "/v1/chat/completions", "/v1/responses"]);
export const FAST_ROUTES: ReadonlySet<string> = new Set(["/v1/models"]);
export const MINUTE = 60_000;

// Posto mais próximo (nearest-rank) sobre valores já ordenados.
export function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[i] ?? null;
}

export function latencyStats(values: number[]): LatencyStats {
  const s = [...values].sort((a, b) => a - b);
  return { n: s.length, p50: percentile(s, 0.5), p95: percentile(s, 0.95), max: s.at(-1) ?? null };
}

export function statusClass(status: number): "2xx" | "4xx" | "5xx" | "499" | "outros" {
  if (status === 499) return "499";
  if (status >= 200 && status < 300) return "2xx";
  if (status >= 400 && status < 500) return "4xx";
  if (status >= 500 && status < 600) return "5xx";
  return "outros";
}

const inWindow = (t: number, now: number, minutes: number): boolean => t > now - minutes * MINUTE && t <= now;

export function windowStats(
  entries: GinEntry[],
  failures: UpstreamFailure[],
  now: number,
  minutes: number,
): WindowStats {
  const es = entries.filter((e) => inWindow(e.t, now, minutes));
  const status = { "2xx": 0, "4xx": 0, "5xx": 0, "499": 0, outros: 0 };
  const rotas = new Map<string, number>();
  const gen: number[] = [];
  const fast: number[] = [];
  let gen4xx = 0;
  let genBad = 0;
  for (const e of es) {
    status[statusClass(e.status)]++;
    rotas.set(e.route, (rotas.get(e.route) ?? 0) + 1);
    if (GENERATION_ROUTES.has(e.route)) {
      gen.push(e.latencyMs);
      const cls = statusClass(e.status);
      if (cls === "4xx") gen4xx++;
      if (cls === "4xx" || cls === "5xx" || cls === "499") genBad++;
    } else if (FAST_ROUTES.has(e.route)) {
      fast.push(e.latencyMs);
    }
  }
  const porRota: WindowStats["porRota"] = {};
  for (const [r, n] of [...rotas.entries()].sort((a, b) => b[1] - a[1])) porRota[r] = { total: n, reqPorMin: n / minutes };
  return {
    janelaMin: minutes,
    total: es.length,
    reqPorMin: es.length / minutes,
    porRota,
    geracao: latencyStats(gen),
    rapidas: latencyStats(fast),
    status,
    // Só gerações: a sonda /v1/models e /v0/management/* não medem a saúde do proxy. Sem geração → null.
    erroPct: gen.length === 0 ? null : (genBad / gen.length) * 100,
    geracao4xxPct: gen.length === 0 ? 0 : (gen4xx / gen.length) * 100,
    falhasUpstream: failures.filter((f) => inWindow(f.t, now, minutes)).length,
  };
}

export interface ProxySeries {
  // Início de cada minuto (ms), mais antigo primeiro.
  t: number[];
  reqPorMin: number[];
  p95Ms: (number | null)[];
  erros: number[];
  // Mediana de tokens de saída/s por minuto, por provedor (só com usage_queue).
  tokensPorSegundo: Record<string, (number | null)[]>;
}

export function tokensPerSecond(r: UsageRecord): number | null {
  return !r.failed && r.latencyMs > 0 && r.tokens.output > 0 ? r.tokens.output / (r.latencyMs / 1000) : null;
}

export function seriesStats(entries: GinEntry[], records: UsageRecord[], now: number, minutes = 60): ProxySeries {
  const start0 = Math.floor(now / MINUTE) * MINUTE - (minutes - 1) * MINUTE;
  const idx = (t: number): number => Math.floor((t - start0) / MINUTE);
  const lat: number[][] = Array.from({ length: minutes }, () => []);
  const out: ProxySeries = {
    t: Array.from({ length: minutes }, (_, i) => start0 + i * MINUTE),
    reqPorMin: new Array<number>(minutes).fill(0),
    p95Ms: new Array<number | null>(minutes).fill(null),
    erros: new Array<number>(minutes).fill(0),
    tokensPorSegundo: {},
  };
  for (const e of entries) {
    const i = idx(e.t);
    if (i < 0 || i >= minutes) continue;
    out.reqPorMin[i] = (out.reqPorMin[i] ?? 0) + 1;
    if (e.status >= 400) out.erros[i] = (out.erros[i] ?? 0) + 1;
    if (GENERATION_ROUTES.has(e.route)) lat[i]?.push(e.latencyMs);
  }
  lat.forEach((v, i) => {
    out.p95Ms[i] = percentile(
      [...v].sort((a, b) => a - b),
      0.95,
    );
  });
  const perProv = new Map<string, number[][]>();
  for (const r of records) {
    const tps = tokensPerSecond(r);
    const t = Date.parse(r.timestamp);
    if (tps === null || Number.isNaN(t)) continue;
    const i = idx(t);
    if (i < 0 || i >= minutes) continue;
    const buckets = perProv.get(r.provider) ?? Array.from({ length: minutes }, () => [] as number[]);
    buckets[i]?.push(tps);
    perProv.set(r.provider, buckets);
  }
  for (const [prov, buckets] of perProv) {
    out.tokensPorSegundo[prov] = buckets.map((b) =>
      percentile(
        [...b].sort((x, y) => x - y),
        0.5,
      ),
    );
  }
  return out;
}

export function modelStats(records: UsageRecord[]): ModelStats[] {
  const groups = new Map<string, UsageRecord[]>();
  for (const r of records) {
    const k = `${r.provider}\u0000${r.model}`;
    const g = groups.get(k) ?? [];
    g.push(r);
    groups.set(k, g);
  }
  const out: ModelStats[] = [];
  for (const g of groups.values()) {
    const first = g[0];
    if (first === undefined) continue;
    const tps = g.map(tokensPerSecond).filter((v): v is number => v !== null);
    const sortedTps = [...tps].sort((a, b) => a - b);
    const lat = latencyStats(g.map((r) => r.latencyMs));
    out.push({
      provedor: first.provider,
      modelo: first.model,
      chamadas: g.length,
      falhas: g.filter((r) => r.failed).length,
      tokensEntrada: g.reduce((a, r) => a + r.tokens.input, 0),
      tokensSaida: g.reduce((a, r) => a + r.tokens.output, 0),
      tokensCache: g.reduce((a, r) => a + r.tokens.cached, 0),
      tokensPorSegundo: { n: tps.length, p50: percentile(sortedTps, 0.5), p95: percentile(sortedTps, 0.95) },
      latenciaMs: { p50: lat.p50, p95: lat.p95 },
    });
  }
  return out.sort((a, b) => b.chamadas - a.chamadas);
}

// Resumo por provedor das contas (já anônimas).
export function providerSummary(accounts: Account[]): { provedor: string; contas: number; indisponiveis: number }[] {
  const m = new Map<string, { provedor: string; contas: number; indisponiveis: number }>();
  for (const a of accounts) {
    const p = m.get(a.provedor) ?? { provedor: a.provedor, contas: 0, indisponiveis: 0 };
    p.contas++;
    if (a.indisponivel || a.desativada) p.indisponiveis++;
    m.set(a.provedor, p);
  }
  return [...m.values()];
}
